#pragma once
#include "MeshAudit.h"
#include <numeric>

namespace audit {
constexpr Id none = UINT32_MAX;
inline std::vector<Id> sequence(Id n) {
    std::vector<Id> ids(n);
    std::iota(ids.begin(), ids.end(), 0);
    return ids;
}
} // namespace audit
