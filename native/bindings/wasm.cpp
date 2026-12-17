#include "MeshAudit.h"
#include <cstdlib>
#include <iterator>

// This reactor uses the standard containers with the WASI C allocator.
// Each audit gets a fresh instance. Allocation failures stop only the worker.
void *operator new(size_t n) {
    if (auto p = malloc(n)) return p;
    __builtin_trap();
}
void operator delete(void *p) noexcept { free(p); }
void operator delete(void *p, size_t) noexcept { free(p); }

using namespace audit;
namespace {
Points points;
Faces input;
Results result;
} // namespace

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
    if (index >= int(std::size(fields))) __builtin_trap();
    Finding &item = *fields[index];
    if (field == 0) return uintptr_t(&item.count);
    if (field == 1) return item.indices.size();
    return uintptr_t(item.indices.data());
}

int analyze(int mode) {
    return static_cast<int>(audit::analyze(points, input, static_cast<Mode>(mode), result));
}
int summary() {
    return (result.summary.topologyErrors ? 1 : 0) | (result.summary.watertight ? 2 : 0);
}
}
