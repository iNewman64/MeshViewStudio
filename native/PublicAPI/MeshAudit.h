#pragma once
#include <array>
#include <cstdint>
#include <vector>

namespace audit {
using Id = uint32_t;
using Point = std::array<double, 3>;
using Face = std::array<Id, 3>;
using Points = std::vector<Point>;
using Faces = std::vector<Face>;

// Counts and rendering indices have different units: e.g. intersecting
// pairs are counted once while every affected triangle is returned once.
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

struct Summary {
    bool topologyErrors = false;
    bool watertight = false;
};

struct Results {
    Summary summary;
    Finding boundary, holes, overlap, repeated, duplicates, normals, crossings, badEdges, badVertices,
        collapsed;
};

enum class Mode { Full, Boundary, Overlap };
enum class Status { Ok, InvalidCoordinate, InvalidIndex, EmptyMesh };

// Input is indexed triangles. Returned indices refer to the original points.
// Only Full evaluates the summary. Multiple calls may reuse the same output.
Status analyze(const Points &points, const Faces &faces, Mode mode, Results &result);
} // namespace audit
