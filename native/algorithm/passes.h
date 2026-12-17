#pragma once
#include "MeshAudit.h"

namespace audit {
std::vector<Id> weld(const Points &points, Finding *duplicates);
void indexedDuplicates(const Faces &input, Finding &out);
void topology(const Points &v, const Faces &f, Results &r, bool full);
void contacts(const Points &points, const Faces &faces, Results &r, bool full);
} // namespace audit
