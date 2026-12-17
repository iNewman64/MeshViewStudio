#include <MeshAudit.h>

// Exercise the public header as a consumer of the compiled library, without
// access to internal geometry types, WebAssembly or the application.
int main() {
    using namespace audit;
    const Points points{{0, 0, 0}, {1, 0, 0}, {0, 1, 0}, {0, 0, 1}};
    const Faces shell{{0, 2, 1}, {0, 1, 3}, {1, 2, 3}, {2, 0, 3}};
    Results out;
    if (analyze(points, shell, Mode::Full, out) != Status::Ok || out.summary.topologyErrors ||
        !out.summary.watertight) return 1;

    const Faces patch{shell[0], shell[1]};
    if (analyze(points, patch, Mode::Full, out) != Status::Ok || out.summary.topologyErrors ||
        out.summary.watertight || out.holes.count != 1 || out.boundary.indices.size() != 8) return 2;

    if (analyze(points, {shell[0], shell[0]}, Mode::Overlap, out) != Status::Ok ||
        out.overlap.count != 2 || !out.boundary.indices.empty()) return 3;
    if (analyze(points, patch, Mode::Boundary, out) != Status::Ok ||
        out.boundary.count != 4 || !out.overlap.indices.empty()) return 4;
    if (analyze(points, {{0, 1, 4}}, Mode::Full, out) != Status::InvalidIndex) return 5;
    if (analyze(points, {}, Mode::Full, out) != Status::EmptyMesh) return 6;
    return 0;
}
