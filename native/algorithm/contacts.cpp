#include "passes.h"
#include "core/geometry.h"
#include "core/index.h"

namespace audit {
namespace {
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
 } // namespace

void contacts(const Points &points, const Faces &faces, Results &r, bool full) {
    Contacts(points, faces, full).check(r);
}
} // namespace audit
