cmake_minimum_required(VERSION 3.16)
project(MeshAudit LANGUAGES CXX)

add_library(MeshAudit STATIC
    algorithm/audit.cpp
    algorithm/contacts.cpp
    algorithm/duplicates.cpp
    algorithm/topology.cpp)
target_include_directories(MeshAudit PUBLIC PublicAPI PRIVATE .)
target_compile_features(MeshAudit PUBLIC cxx_std_17)
if(MSVC)
    target_compile_options(MeshAudit PRIVATE /fp:strict)
else()
    target_compile_options(MeshAudit PRIVATE -ffp-contract=off)
endif()

if(CMAKE_SOURCE_DIR STREQUAL PROJECT_SOURCE_DIR)
    include(CTest)
    if(BUILD_TESTING)
        add_executable(MeshAuditTest tests/public_api.cpp)
        target_link_libraries(MeshAuditTest PRIVATE MeshAudit)
        add_test(NAME MeshAudit.PublicAPI COMMAND MeshAuditTest)
    endif()
endif()
