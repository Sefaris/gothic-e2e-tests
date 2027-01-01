"""Read-only, isolated ZenKit static inspections. The engine is never started."""
import collections
import importlib.metadata
import json
import math
import pathlib
import sys

PIN = "1.3.0.4"


def checked(obj):
    # The pinned ctypes binding can return a null handle for a rejected input.
    if not getattr(obj, "_handle", None):
        raise ValueError("ZenKit rejected the input")
    return obj


def check(kind, expected, actual, passed):
    return {"kind": kind, "expected": expected, "actual": actual, "passed": bool(passed)}


def named_checks(kind, requests, names):
    return [check(kind, name, sum(n.upper() == name.upper() for n in names),
                  any(n.upper() == name.upper() for n in names)) for name in requests]


def world(z, path, request):
    version = {"g1": z.GameVersion.GOTHIC1, "g2": z.GameVersion.GOTHIC2}.get(request["engine"])
    w = checked(z.World.load(path, version))
    stack = list(w.root_objects)
    roots = len(stack)
    names = []
    kinds = collections.Counter()
    visuals = set()
    while stack:
        v = stack.pop()
        names.append(v.name)
        kinds[type(v).__name__] += 1
        vis = v.visual
        if vis and vis.name:
            visuals.add(vis.name.upper())
        stack.extend(v.children)
    points = [p.name for p in w.way_net.points]
    edges = [(e.a, e.b) for e in w.way_net.edges]
    graph = [[] for _ in points]
    invalid = 0
    for a, b in edges:
        if not (0 <= a < len(points) and 0 <= b < len(points)):
            invalid += 1
            continue
        graph[a].append(b)
        graph[b].append(a)
    report = {"roots": roots, "vobs": len(names), "vobTypes": dict(sorted(kinds.items())),
              "distinctVisuals": len(visuals), "waypoints": len(points), "edges": len(edges)}
    checks = [check("valid-waypoint-edge-indices", 0, invalid, invalid == 0)]
    checks += named_checks("vob", request["vobs"], names)
    checks += named_checks("waypoint", request["waypoints"], points)
    for route in request["routes"]:
        start, end = route
        a = [i for i, n in enumerate(points) if n.upper() == start.upper()]
        b = [i for i, n in enumerate(points) if n.upper() == end.upper()]
        found = None
        if len(a) == 1 and len(b) == 1:
            visited = {a[0]}
            queue = collections.deque(a)
            while queue and b[0] not in visited:
                for neighbor in graph[queue.popleft()]:
                    if neighbor not in visited:
                        visited.add(neighbor)
                        queue.append(neighbor)
            # Reachability alone is asserted; no physical navigation claim.
            found = b[0] in visited
        checks.append(check("waynet-reachable", route,
                            {"uniqueEndpoints": len(a) == len(b) == 1, "reachable": found}, found is True))
    return report, checks


def dat(z, path, request):
    data = checked(z.DaedalusScript.load(path))
    symbols = [s for s in data.symbols if s is not None]
    names = [s.name for s in symbols]
    return ({"symbols": len(symbols), "symbolTypes": dict(collections.Counter(s.type.name for s in symbols))},
            named_checks("symbol", request["symbols"], names))


def animation(z, path, request):
    a = checked(z.ModelAnimation.load(path))
    samples = len(a.samples)
    facts = {"name": a.name, "frames": a.frame_count, "nodes": a.node_count,
             "fps": a.fps, "samples": samples, "nodeIndices": a.node_indices, "checksum": a.checksum}
    checks = [check("animation-sample-count", a.frame_count * a.node_count, samples,
                    samples == a.frame_count * a.node_count),
              check("animation-fps-positive", "> 0", a.fps, math.isfinite(a.fps) and a.fps > 0),
              check("animation-frames-positive", "> 0", a.frame_count, a.frame_count > 0)]
    if request["minFrames"] is not None:
        checks.append(check("minimum-frames", request["minFrames"], a.frame_count, a.frame_count >= request["minFrames"]))
    return facts, checks


def hierarchy(z, path, request):
    h = checked(z.ModelHierarchy.load(path))
    nodes = h.nodes
    names = [n.name for n in nodes]
    invalid = sum(not (-1 <= n.parent < i) for i, n in enumerate(nodes))
    return ({"nodes": len(nodes), "checksum": h.checksum},
            [check("valid-hierarchy-parent-indices", 0, invalid, invalid == 0)] +
            named_checks("bone", request["bones"], names))


def texture(z, path, request):
    t = checked(z.Texture.load(path))
    return ({"width": t.width, "height": t.height, "mipmaps": t.mipmap_count, "format": t.format.name},
            [check("positive-texture-dimensions", "> 0", [t.width, t.height], t.width > 0 and t.height > 0),
             check("positive-mipmap-count", "> 0", t.mipmap_count, t.mipmap_count > 0)])


def archive(z, path, request):
    vfs = z.Vfs()
    vfs.mount_disk(path)
    stack = [("", vfs.root)]
    files = []
    while stack:
        prefix, node = stack.pop()
        if node.is_file():
            files.append(prefix)
        elif node.is_dir():
            for child in node.children:
                name = (prefix + "/" + child.name).lstrip("/")
                stack.append((name, child))
    requested = [s.replace("\\", "/").lstrip("/") for s in request["files"]]
    return {"files": len(files)}, [check("archive-nonempty", "> 0", len(files), len(files) > 0)] + named_checks("archive-file", requested, files)


def main():
    cache, raw = sys.argv[1:]
    sys.path.insert(0, cache)
    request = json.loads(raw)
    report = {"checks": [], "facts": {}, "warnings": []}
    try:
        distribution = importlib.metadata.distribution("zenkit")
        version = distribution.version
        if not pathlib.Path(distribution.locate_file("")).resolve().is_relative_to(pathlib.Path(cache).resolve()):
            raise ModuleNotFoundError("Pinned ZenKit is not installed in the selected cache")
        if version != PIN:
            raise RuntimeError(f"ZenKit {PIN} required; found {version}")
        import zenkit as z

        if request["probe"]:
            return {"status": "PASS", "version": version, **report}
        log = []
        z.set_logger(z.LogLevel.WARNING, lambda level, name, message: log.append((level.name, name, message)))
        path = pathlib.Path(request["file"])
        impl = {"ZEN": world, "DAT": dat, "MAN": animation, "MDH": hierarchy,
                "TEX": texture, "VDF": archive, "MOD": archive}[request["format"]]
        facts, checks = impl(z, path, request)
        report["facts"] = facts
        report["checks"] = checks
        report["warnings"] = [f"{level}: {name}: {msg}" for level, name, msg in log]
        if any(level == "ERROR" for level, _, _ in log):
            return {"status": "FAIL", "version": version, "error": "ZenKit reported a parser error", **report}
        return {"status": "PASS" if all(c["passed"] for c in checks) else "FAIL", "version": version, **report}
    except (ModuleNotFoundError, ImportError) as error:
        return {"status": "UNSUPPORTED", "error": f"ZenKit unavailable: {error}", **report}
    except Exception as error:
        return {"status": "FAIL", "error": str(error), **report}


if __name__ == "__main__":
    print(json.dumps(main(), ensure_ascii=True, allow_nan=False))
