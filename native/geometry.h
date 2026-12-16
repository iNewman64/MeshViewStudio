#pragma once
#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <vector>

namespace audit {
using Id = uint32_t;
using Point = std::array<double, 3>;
using Face = std::array<Id, 3>;
using Points = std::vector<Point>;
using Faces = std::vector<Face>;

inline Point operator-(Point a, Point b) { return {a[0] - b[0], a[1] - b[1], a[2] - b[2]}; }
inline Point cross(Point a, Point b) {
    return {a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]};
}
inline double dot(Point a, Point b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
inline int sign(double a) { return (a > 0) - (a < 0); }

// Error-free sum/product transforms. In a nearly singular determinant keep
// the low bits of every difference and product, with contraction disabled.
struct Expansion {
    double terms[192];
    int size = 0;
    void add(double x) {
        int n = 0;
        for (int i = 0; i < size; ++i) {
            double y = terms[i], s = x + y, b = s - x;
            double error = (x - (s - b)) + (y - b);
            if (error) terms[n++] = error;
            x = s;
        }
        if (x) terms[n++] = x;
        size = n;
    }
    void product(double a, double b) {
        double sa = 134217729 * a, sb = 134217729 * b;
        double ah = sa - (sa - a), bh = sb - (sb - b);
        double al = a - ah, bl = b - bh, p = a * b;
        add((((ah * bh - p) + ah * bl) + al * bh) + al * bl);
        add(p);
    }
    int result() const { return size ? sign(terms[size - 1]) : 0; }
};

inline int orient2(Point a, Point b, Point c, int axis) {
    int i = (axis + 1) % 3, j = (axis + 2) % 3;
    double p = (a[i] - c[i]) * (b[j] - c[j]), q = (a[j] - c[j]) * (b[i] - c[i]);
    if (std::abs(p - q) > 1e-15 * (std::abs(p) + std::abs(q))) return sign(p - q);
    if ((a[i] == b[i] && a[i] == c[i]) || (a[j] == b[j] && a[j] == c[j])) return 0;
    Expansion e;
    for (int k = 0; k < 3; ++k) {
        e.product(a[i], b[j]);
        e.product(-a[j], b[i]);
        Point t = a;
        a = b;
        b = c;
        c = t;
    }
    return e.result();
}

inline int orient3(Point a, Point b, Point c, Point d) {
    Point x = a - d, y = b - d, z = c - d;
    double det = dot(x, cross(y, z)), bound = 0;
    for (int i = 0; i < 3; ++i) {
        if (x[i] == 0 && y[i] == 0 && z[i] == 0) return 0;
        int j = (i + 1) % 3, k = (i + 2) % 3;
        bound += std::abs(x[i]) * (std::abs(y[j] * z[k]) + std::abs(y[k] * z[j]));
    }
    if (std::abs(det) > 2e-15 * bound) return sign(det);
    if (a == d || b == d || c == d) return 0;
    Expansion total;
    // Expand the homogeneous 4x4 determinant into 24 signed triple
    // products. Each contributes at most four double components.
    Point rows[] = {a, b, c, d};
    for (int r = 0; r < 4; ++r) {
        Point u = rows[r], v = rows[(r + 1) % 4], w = rows[(r + 2) % 4];
        for (int i = 0; i < 3; ++i) {
            int j = (i + 1) % 3, k = (i + 2) % 3;
            Expansion minor;
            minor.product(v[j], w[k]);
            minor.product(-v[k], w[j]);
            for (int t = 0; t < minor.size; ++t)
                total.product(r % 2 ? -u[i] : u[i], minor.terms[t]);
        }
    }
    return total.result();
}

struct Box {
    Point lo, hi;
    void include(const Box &b) {
        for (int i = 0; i < 3; ++i) {
            lo[i] = std::min(lo[i], b.lo[i]);
            hi[i] = std::max(hi[i], b.hi[i]);
        }
    }
    bool intersects(const Box &b) const {
        for (int i = 0; i < 3; ++i)
            if (hi[i] < b.lo[i] || lo[i] > b.hi[i]) return false;
        return true;
    }
};

struct Triangle {
    Point p[3];
    Triangle(const Points &v, Face f) : p{v[f[0]], v[f[1]], v[f[2]]} {}
    int projection() const {
        Point n = cross(p[1] - p[0], p[2] - p[0]);
        int axis = 0;
        for (int i = 1; i < 3; ++i)
            if (std::abs(n[i]) > std::abs(n[axis])) axis = i;
        for (int i = 0; i < 3; ++i, axis = (axis + 1) % 3)
            if (orient2(p[0], p[1], p[2], axis)) return axis;
        return -1;
    }
    Box bounds() const {
        Box box{p[0], p[0]};
        for (int i = 1; i < 3; ++i)
            box.include({p[i], p[i]});
        return box;
    }
    // Strict separation along either triangle's edge normals excludes
    // coplanar contact at a point or along a segment.
    bool separates(const Triangle &other, int axis) const {
        int inside = orient2(p[0], p[1], p[2], axis);
        for (int i = 0; i < 3; ++i) {
            bool any = false;
            for (Point q : other.p)
                if (orient2(p[i], p[(i + 1) % 3], q, axis) == inside) {
                    any = true;
                    break;
                }
            if (!any) return true;
        }
        return false;
    }
    bool contains(Point q, int axis) const {
        int inside = orient2(p[0], p[1], p[2], axis);
        for (int i = 0; i < 3; ++i)
            if (orient2(p[i], p[(i + 1) % 3], q, axis) == -inside) return false;
        return true;
    }
    bool pierces(const Triangle &other, const int side[3]) const {
        for (int i = 0; i < 3; ++i) {
            int j = (i + 1) % 3;
            Point a = p[i], b = p[j];
            if (!side[i] && a != other.p[0] && a != other.p[1] && a != other.p[2] &&
                other.contains(a, other.projection()))
                return true;
            if (side[i] * side[j] >= 0) continue;
            bool pos = false, neg = false;
            for (int k = 0; k < 3; ++k) {
                int s = orient3(a, b, other.p[k], other.p[(k + 1) % 3]);
                pos |= s > 0;
                neg |= s < 0;
            }
            if (!pos || !neg) return true;
        }
        return false;
    }
};

enum class Contact { none, overlap, crossing };
inline Contact classify(const Triangle &a, const Triangle &b, bool full) {
    int sideB[3], sideA[3];
    for (int i = 0; i < 3; ++i) {
        sideB[i] = orient3(a.p[0], a.p[1], a.p[2], b.p[i]);
        if (!full && sideB[i]) return Contact::none;
    }
    if (!sideB[0] && !sideB[1] && !sideB[2]) {
        int axis = a.projection();
        return a.separates(b, axis) || b.separates(a, axis) ? Contact::none : Contact::overlap;
    }
    if (sideB[0] == sideB[1] && sideB[1] == sideB[2]) return Contact::none;
    for (int i = 0; i < 3; ++i)
        sideA[i] = orient3(b.p[0], b.p[1], b.p[2], a.p[i]);
    return a.pierces(b, sideA) || b.pierces(a, sideB) ? Contact::crossing : Contact::none;
}
} // namespace audit
