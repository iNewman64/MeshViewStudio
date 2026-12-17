#include "passes.h"
#include "core/geometry.h"
#include "core/index.h"

namespace audit {
namespace {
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
} // namespace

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
} // namespace audit
