#include "passes.h"
#include "core/geometry.h"

namespace audit {
Status analyze(const Points &points, const Faces &input, Mode mode, Results &result) {
    result = {};
    if (input.empty()) return Status::EmptyMesh;
    const bool full = mode == Mode::Full;
    for (const auto &p : points)
        for (double x : p)
            if (!std::isfinite(x) || std::abs(x) > 1e90 || (x && std::abs(x) < 1e-80)) return Status::InvalidCoordinate;
    Faces valid;
    valid.reserve(input.size());
    {
        auto map = weld(points, full ? &result.duplicates : nullptr);
        for (auto face : input) {
            for (Id &x : face) {
                if (x >= points.size()) return Status::InvalidIndex;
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
    if (mode != Mode::Overlap) topology(points, valid, result, full);
    if (mode != Mode::Boundary) contacts(points, valid, result, full);
    if (full) {
        // Open terrain is valid. A closed surface can still be inverted or
        // have duplicate point records after exact-coordinate welding.
        const bool invalidSurface = result.badEdges.count || result.badVertices.count ||
                                    result.overlap.count || result.crossings.count || result.collapsed.count;
        result.summary.topologyErrors = invalidSurface || result.normals.count ||
                                        result.repeated.count || result.duplicates.count;
        result.summary.watertight = !valid.empty() && !invalidSurface &&
                                    !result.boundary.count && !result.holes.count;
    }
    return Status::Ok;
}
} // namespace audit
