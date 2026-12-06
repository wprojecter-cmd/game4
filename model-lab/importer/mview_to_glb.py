#!/usr/bin/env python3
"""Convert a public Marmoset Viewer .mview container to a GLB preview."""
import json
import math
import os
import re
import struct
import sys


def fail(message):
    raise RuntimeError(message)


def read_metadata(data):
    tail_start = max(0, len(data) - 2 * 1024 * 1024)
    tail = data[tail_start:]
    decoder = json.JSONDecoder()
    for match in reversed(list(re.finditer(rb"\{", tail))):
        try:
            text = tail[match.start():].decode("utf-8")
            value, _ = decoder.raw_decode(text)
            if isinstance(value, dict) and isinstance(value.get("meshes"), list):
                return value
        except (UnicodeDecodeError, json.JSONDecodeError, ValueError):
            continue
    fail("Не удалось найти JSON-метаданные MVIEW в конце файла.")


def read_blocks(data, mesh_records):
    blocks = {}
    for match in re.finditer(rb"mesh\d+\.dat\x00", data):
        name = match.group(0)[:-1].decode("ascii")
        mime_at = data.find(b"model/mset\x00", match.end(), min(len(data), match.end() + 128))
        if mime_at < 0:
            continue
        sizes_at = mime_at + len(b"model/mset\x00") + 4
        if sizes_at + 8 > len(data):
            continue
        size_a, size_b = struct.unpack_from("<II", data, sizes_at)
        payload_at = sizes_at + 8
        if size_a != size_b or size_a <= 0 or payload_at + size_a > len(data):
            continue
        blocks[name] = data[payload_at:payload_at + size_a]
    if not blocks:
        fail("Не найдены бинарные блоки геометрии MVIEW.")
    return blocks


def align4(blob):
    return blob + (b"\x00" * ((-len(blob)) % 4))


def convert(source, destination):
    data = open(source, "rb").read()
    if len(data) < 128:
        fail("Файл слишком мал и не похож на MVIEW.")
    metadata = read_metadata(data)
    records = metadata["meshes"]
    blocks = read_blocks(data, records)

    binary = bytearray()
    buffer_views = []
    accessors = []
    gltf_meshes = []
    nodes = []
    scene_nodes = []

    def add_view(payload, target):
        nonlocal binary
        binary.extend(b"\x00" * ((-len(binary)) % 4))
        offset = len(binary)
        binary.extend(payload)
        index = len(buffer_views)
        view = {"buffer": 0, "byteOffset": offset, "byteLength": len(payload)}
        if target:
            view["target"] = target
        buffer_views.append(view)
        return index

    def add_accessor(view, component_type, count, kind, minimum=None, maximum=None):
        accessor = {
            "bufferView": view,
            "byteOffset": 0,
            "componentType": component_type,
            "count": count,
            "type": kind
        }
        if minimum is not None:
            accessor["min"] = minimum
        if maximum is not None:
            accessor["max"] = maximum
        accessors.append(accessor)
        return len(accessors) - 1

    valid_count = 0
    for mesh_index, record in enumerate(records):
        filename = str(record.get("file") or ("mesh%d.dat" % mesh_index))
        payload = blocks.get(filename)
        if payload is None:
            # Some MVIEW revisions use a path in the metadata; match by basename.
            payload = blocks.get(os.path.basename(filename))
        if payload is None:
            continue

        vertex_count = int(record.get("vertexCount") or 0)
        index_count = int(record.get("indexCount") or 0)
        wire_count = int(record.get("wireCount") or 0)
        index_size = int(record.get("indexTypeSize") or 2)
        declared_stride = int(record.get("vertexStride") or 32)
        stride = declared_stride
        if vertex_count <= 0 or index_count < 3 or index_count % 3:
            continue
        if index_size not in (2, 4) or stride < 12 or stride > 256:
            continue

        indices_bytes = index_count * index_size
        wire_bytes = wire_count * index_size
        vertex_offset = indices_bytes + wire_bytes

        # Some MVIEW revisions omit per-vertex padding/attributes from
        # vertexStride metadata. If the remaining payload divides exactly
        # into a larger per-vertex record, prefer that measured stride.
        vertex_data_bytes = len(payload) - vertex_offset
        if vertex_data_bytes > 0 and vertex_data_bytes % vertex_count == 0:
            measured_stride = vertex_data_bytes // vertex_count
            if stride < measured_stride <= 256:
                stride = measured_stride

        expected = vertex_offset + vertex_count * stride
        if expected > len(payload):
            continue

        indices = struct.unpack_from("<" + ("H" if index_size == 2 else "I") * index_count, payload, 0)
        if not indices or max(indices) >= vertex_count:
            continue

        positions = []
        for i in range(vertex_count):
            xyz = struct.unpack_from("<3f", payload, vertex_offset + i * stride)
            if not all(math.isfinite(v) for v in xyz):
                offset = vertex_offset + i * stride
                raw = payload[offset:offset + 12]
                fail(
                    "Некорректные координаты MVIEW: "
                    f"mesh={record.get('name', mesh_index)}, "
                    f"file={filename}, "
                    f"vertex={i}, "
                    f"xyz={xyz}, "
                    f"offset={offset}, "
                    f"stride={stride}, "
                    f"vertex_offset={vertex_offset}, "
                    f"index_count={index_count}, "
                    f"wire_count={wire_count}, "
                    f"index_size={index_size}, "
                    f"payload_size={len(payload)}, "
                    f"expected_size={expected}, "
                    f"bytes={raw.hex()}"
                )
            positions.extend(xyz)
        xs, ys, zs = positions[0::3], positions[1::3], positions[2::3]
        pos_view = add_view(struct.pack("<" + "f" * len(positions), *positions), 34962)
        pos_accessor = add_accessor(
            pos_view, 5126, vertex_count, "VEC3",
            [min(xs), min(ys), min(zs)], [max(xs), max(ys), max(zs)]
        )
        normalized_indices = struct.pack("<" + "I" * index_count, *indices)
        idx_view = add_view(normalized_indices, 34963)
        idx_accessor = add_accessor(idx_view, 5125, index_count, "SCALAR", [min(indices)], [max(indices)])

        material_index = None
        primitive = {"attributes": {"POSITION": pos_accessor}, "indices": idx_accessor, "mode": 4}
        gltf_meshes.append({"name": str(record.get("name") or ("Mesh %d" % mesh_index)), "primitives": [primitive]})
        node = {"name": str(record.get("name") or ("Mesh %d" % mesh_index)), "mesh": len(gltf_meshes) - 1}
        matrix = record.get("transform")
        if isinstance(matrix, list) and len(matrix) == 16 and all(isinstance(v, (int, float)) and math.isfinite(v) for v in matrix):
            node["matrix"] = [float(v) for v in matrix]
        nodes.append(node)
        scene_nodes.append(len(nodes) - 1)
        valid_count += 1

    if not valid_count:
        fail("Не удалось извлечь ни одного корректного меша. Формат MVIEW может отличаться от поддерживаемой версии.")

    binary_bytes = bytes(binary)
    gltf = {
        "asset": {"version": "2.0", "generator": "My Subscribers Model Lab MVIEW importer"},
        "scene": 0,
        "scenes": [{"nodes": scene_nodes}],
        "nodes": nodes,
        "meshes": gltf_meshes,
        "buffers": [{"byteLength": len(binary_bytes)}],
        "bufferViews": buffer_views,
        "accessors": accessors
    }
    json_chunk = json.dumps(gltf, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    json_chunk += b" " * ((-len(json_chunk)) % 4)
    bin_chunk = align4(binary_bytes)
    total_length = 12 + 8 + len(json_chunk) + 8 + len(bin_chunk)
    with open(destination, "wb") as output:
        output.write(struct.pack("<4sII", b"glTF", 2, total_length))
        output.write(struct.pack("<I4s", len(json_chunk), b"JSON"))
        output.write(json_chunk)
        output.write(struct.pack("<I4s", len(bin_chunk), b"BIN\x00"))
        output.write(bin_chunk)
    print(json.dumps({"ok": True, "meshes": valid_count, "vertices": sum(a["count"] for a in accessors if a["type"] == "VEC3"), "indices": sum(a["count"] for a in accessors if a["type"] == "SCALAR")}, ensure_ascii=False))


if __name__ == "__main__":
    try:
        if len(sys.argv) != 3:
            fail("Usage: mview_to_glb.py input.mview output.glb")
        convert(sys.argv[1], sys.argv[2])
    except Exception as exc:
        print(str(exc), file=sys.stderr)
        sys.exit(1)
