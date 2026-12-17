#include "passes.h"
#include "core/geometry.h"
#include "core/index.h"

namespace audit {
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
} // namespace audit
