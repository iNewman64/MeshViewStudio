#include "geometry.h"
#include <cstdlib>
#include <numeric>

// This reactor uses the standard containers with the WASI C allocator.
// Each audit gets a fresh instance. Allocation failures stop only the worker.
void *operator new(size_t n) {
    if (auto p = malloc(n)) return p;
    __builtin_trap();
}
void operator delete(void *p) noexcept { free(p); }
void operator delete(void *p, size_t) noexcept { free(p); }

namespace audit {
constexpr Id none = UINT32_MAX;
struct Finding {
    double count = 0;
    std::vector<Id> indices;
    void edge(Id a, Id b) {
        indices.push_back(a);
        indices.push_back(b);
    }
    void face(Face f) {
        for (Id v : f)
            indices.push_back(v);
    }
};

struct Results {
    Finding boundary, holes, overlap, repeated, duplicates, normals, crossings, badEdges, badVertices,
        collapsed;
};

std::vector<Id> sequence(Id n) {
    std::vector<Id> ids(n);
    std::iota(ids.begin(), ids.end(), 0);
    return ids;
}

// Exact coordinate classes keep close, disjoint surfaces separate. Retain
// the input indices for duplicate-face tests and for the GPU's element buffer.
std::vector<Id> weld(const Points &points, Finding *duplicates) {
    auto ids = sequence(points.size());
    std::sort(ids.begin(), ids.end(),
              [&](Id a, Id b) { return points[a] == points[b] ? a < b : points[a] < points[b]; });
    std::vector<Id> map(ids.size());
    Id last = none;
    for (Id i : ids) {
        if (last != none && points[last] == points[i]) {
            if (duplicates) {
                duplicates->count++;
                duplicates->indices.push_back(i);
            }
        } else
            last = i;
        map[i] = last;
    }
    return map;
}

void indexedDuplicates(const Faces &input, Finding &out) {
    Faces keys = input;
    for (Face &key : keys)
        std::sort(key.begin(), key.end(), [](Id a, Id b) { return a < b; });
    auto ids = sequence(keys.size());
    std::sort(ids.begin(), ids.end(), [&](Id a, Id b) { return keys[a] < keys[b]; });
    for (Id i = 1; i < ids.size(); ++i) {
        if (keys[ids[i]] != keys[ids[i - 1]]) continue;
        if (i == 1 || keys[ids[i]] != keys[ids[i - 2]]) out.face(input[ids[i - 1]]);
        out.count++;
        out.face(input[ids[i]]);
    }
}

struct Sets {
    std::vector<Id> parent;
    explicit Sets(Id n) : parent(sequence(n)) {}
    Id root(Id a) {
        while (a != parent[a]) {
            parent[a] = parent[parent[a]];
            a = parent[a];
        }
        return a;
    }
    void join(Id a, Id b) {
        a = root(a);
        b = root(b);
        if (a != b) parent[a] = b;
    }
};

struct Shell {
    Box box;
    Id first, end;
    double volume;
};

// Half-open projected edges assign a ray through a shared edge to one
// triangle only. Ray direction is +X. Apply this only to closed shells.
bool insideShell(const Shell &shell, Point p, const std::vector<Id> &order, const Points &v,
                 const Faces &faces) {
    for (int i = 0; i < 3; ++i)
        if (p[i] <= shell.box.lo[i] || p[i] >= shell.box.hi[i]) return false;
    bool inside = false;
    for (Id i = shell.first; i < shell.end; ++i) {
        Triangle t(v, faces[order[i]]);
        Point a = t.p[0], b = t.p[1], c = t.p[2];
        int dir = orient2(a, b, c, 0);
        if (!dir) continue;
        if (dir < 0) std::swap(b, c);
        auto accept = [&](Point u, Point w) {
            int s = orient2(u, w, p, 0);
            return s ? s > 0 : (u[1] < w[1] || (u[1] == w[1] && u[2] < w[2]));
        };
        if (accept(a, b) && accept(b, c) && accept(c, a) && orient3(a, b, c, p) > 0) inside = !inside;
    }
    return inside;
}

inline Id next(Id c) { return c % 3 == 2 ? c - 2 : c + 1; }
void orientations(const Points &v, const Faces &f, const std::vector<Id> &mates, Finding &out) {
    std::vector<int8_t> flip(f.size(), -1);
    std::vector<Id> order;
    std::vector<Shell> closed;
    for (Id start = 0; start < f.size(); ++start) {
        if (flip[start] != -1) continue;
        Point origin = v[f[start][0]];
        Shell shell{{origin, origin}, Id(order.size()), 0, 0};
        order.push_back(start);
        flip[start] = 0;
        bool sealed = true;
        Id reversed = 0;
        for (Id i = shell.first; i < order.size(); ++i) {
            Id a = order[i];
            Triangle tri(v, f[a]);
            shell.box.include(tri.bounds());
            shell.volume +=
                (flip[a] ? -1 : 1) * dot(tri.p[0] - origin, cross(tri.p[1] - origin, tri.p[2] - origin));
            reversed += flip[a];
            for (int k = 0; k < 3; ++k) {
                Id other = mates[3 * a + k];
                if (other == none) {
                    sealed = false;
                    continue;
                }
                Id b = other / 3;
                int target = flip[a] ^ (f[a][k] == f[b][other % 3]);
                if (flip[b] == -1) {
                    flip[b] = target;
                    order.push_back(b);
                } else if (flip[b] != target)
                    sealed = false;
            }
        }
        shell.end = order.size();
        if (sealed && shell.volume != 0)
            closed.push_back(shell);
        else if (2 * reversed > shell.end - shell.first)
            for (Id i = shell.first; i < shell.end; ++i)
                flip[order[i]] ^= 1;
    }
    for (const auto &shell : closed) {
        Point sample = v[f[order[shell.first]][0]];
        bool inward = false;
        for (const auto &other : closed)
            if (&other != &shell && insideShell(other, sample, order, v, f)) inward = !inward;
        if ((shell.volume < 0) != inward)
            for (Id i = shell.first; i < shell.end; ++i)
                flip[order[i]] ^= 1;
    }
    for (Id i = 0; i < f.size(); ++i)
        if (flip[i]) {
            out.face(f[i]);
            out.count++;
        }
}

void topology(const Points &v, const Faces &f, Results &r, bool full) {
    Id n = 3 * f.size();
    auto vertex = [&](Id c) { return f[c / 3][c % 3]; };
    auto key = [&](Id c) {
        Id a = vertex(c), b = vertex(next(c));
        return (uint64_t(std::min(a, b)) << 32) | std::max(a, b);
    };
    auto corners = sequence(n);
    std::sort(corners.begin(), corners.end(), [&](Id a, Id b) { return key(a) < key(b); });
    std::vector<Id> mate(full ? n : 0, none);
    Sets fan(full ? n : 0);
    std::vector<uint8_t> bad(full ? v.size() : 0);
    for (Id i = 0, j; i < n; i = j) {
        Id a = corners[i], u = vertex(a), w = vertex(next(a));
        j = i + 1;
        while (j < n && key(corners[j]) == key(a))
            ++j;
        if (j - i == 1) {
            r.boundary.count++;
            r.boundary.edge(u, w);
        }
        if (!full) continue;
        if (j - i == 2) {
            Id b = corners[i + 1];
            mate[a] = b;
            mate[b] = a;
            bool same = vertex(b) == u;
            fan.join(a, same ? b : next(b));
            fan.join(next(a), same ? next(b) : b);
            if (!same) continue;
        } else if (j - i >= 3)
            bad[u] = bad[w] = 1;
        else
            continue;
        r.badEdges.edge(u, w);
        r.badEdges.count++;
    }
    if (!full) return;
    // Each fan is a separate boundary vertex. Joining its incident open
    // half-edges keeps pinched loops separate, even with flipped faces.
    std::vector<Id> first(v.size(), none);
    for (Id c = 0; c < n; ++c) {
        Id u = vertex(c), root = fan.root(c);
        if (first[u] == none)
            first[u] = root;
        else if (first[u] != root)
            bad[u] = 1;
    }
    for (Id u = 0; u < bad.size(); ++u)
        if (bad[u]) {
            r.badVertices.indices.push_back(u);
            r.badVertices.count++;
        }
    for (Id c = 0; c < n; ++c)
        if (mate[c] == none) {
            Id b = next(c);
            r.holes.edge(vertex(c), vertex(b));
            if (fan.root(c) == fan.root(b))
                r.holes.count++;
            else
                fan.join(c, b);
        }
    orientations(v, f, mate, r.normals);
}

// Query a median-split AABB tree once per triangle. Each pair is tested
// once, without ever materializing a list of candidate pairs.
class Contacts {
    struct Node {
        Box box;
        Id first, end, left = none, right = none;
    };
    const Points &v;
    const Faces &f;
    std::vector<Node> nodes;
    std::vector<Box> boxes;
    std::vector<Id> order;
    std::vector<uint8_t> overlap, crossing;
    bool full;
    Id build(Id a, Id b) {
        Id index = nodes.size();
        Box box = boxes[order[a]];
        for (Id i = a + 1; i < b; ++i)
            box.include(boxes[order[i]]);
        nodes.push_back({box, a, b});
        if (b - a > 8) {
            Point span = box.hi - box.lo;
            int axis = std::max_element(span.begin(), span.end()) - span.begin();
            Id m = (a + b) / 2;
            std::nth_element(order.begin() + a, order.begin() + m, order.begin() + b, [&](Id i, Id j) {
                return boxes[i].lo[axis] + boxes[i].hi[axis] < boxes[j].lo[axis] + boxes[j].hi[axis];
            });
            nodes[index].left = build(a, m);
            nodes[index].right = build(m, b);
        }
        return index;
    }
    void visit(Id node, Id i, Results &r) {
        const Node &n = nodes[node];
        if (!boxes[i].intersects(n.box)) return;
        if (n.left != none) {
            visit(n.left, i, r);
            visit(n.right, i, r);
            return;
        }
        for (Id k = n.first; k < n.end; ++k) {
            Id j = order[k];
            if (j <= i || (!full && overlap[i] && overlap[j]) || !boxes[i].intersects(boxes[j])) continue;
            auto kind = classify(Triangle(v, f[i]), Triangle(v, f[j]), full);
            if (kind == Contact::overlap) overlap[i] = overlap[j] = 1;
            if (kind == Contact::crossing) {
                crossing[i] = crossing[j] = 1;
                r.crossings.count++;
            }
        }
    }

  public:
    Contacts(const Points &points, const Faces &faces, bool all)
        : v(points), f(faces), order(sequence(f.size())), overlap(f.size()), crossing(f.size()), full(all) {}
    void check(Results &r) {
        if (f.size() < 2) return;
        boxes.reserve(f.size());
        for (Face t : f)
            boxes.push_back(Triangle(v, t).bounds());
        build(0, f.size());
        for (Id i = 0; i < f.size(); ++i)
            visit(0, i, r);
        for (Id i = 0; i < f.size(); ++i) {
            if (overlap[i]) {
                r.overlap.face(f[i]);
                r.overlap.count++;
            }
            if (crossing[i]) r.crossings.face(f[i]);
        }
    }
};

Points points;
Faces input;
Results result;
extern "C" {
// JS creates one instance per job. No pointers survive a worker termination.
void *prepare(Id vertices, Id triangles) {
    points.resize(vertices);
    input.resize(triangles);
    return points.data();
}

uintptr_t report(int index, int field) {
    if (index < 0) return uintptr_t(input.data());
    Finding *fields[] = {&result.boundary,    &result.holes,    &result.overlap,   &result.repeated,
                         &result.duplicates,  &result.normals,  &result.crossings, &result.badEdges,
                         &result.badVertices, &result.collapsed};
    Finding &item = *fields[index];
    if (field == 0) return uintptr_t(&item.count);
    if (field == 1) return item.indices.size();
    return uintptr_t(item.indices.data());
}

int analyze(int mode) {
    bool full = mode == 0;
    for (const auto &p : points)
        for (double x : p)
            if (!std::isfinite(x) || std::abs(x) > 1e90 || (x && std::abs(x) < 1e-80)) return 1;
    Faces valid;
    valid.reserve(input.size());
    {
        auto map = weld(points, full ? &result.duplicates : nullptr);
        for (auto face : input) {
            for (Id &x : face) {
                if (x >= points.size()) return 2;
                x = map[x];
            }
            if (Triangle(points, face).projection() < 0) {
                if (full) {
                    result.collapsed.count++;
                    result.collapsed.face(face);
                }
            } else
                valid.push_back(face);
        }
    }
    if (full) indexedDuplicates(input, result.repeated);
    if (mode != 2) topology(points, valid, result, full);
    if (mode != 1) Contacts(points, valid, full).check(result);
    return 0;
}
}
} // namespace audit
