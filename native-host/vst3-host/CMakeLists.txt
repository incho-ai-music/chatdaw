cmake_minimum_required(VERSION 3.25)

project(ChatDawVst3Host LANGUAGES CXX OBJCXX)

set(SMTG_ENABLE_VST3_PLUGIN_EXAMPLES OFF CACHE BOOL "" FORCE)
set(SMTG_ENABLE_VST3_HOSTING_EXAMPLES OFF CACHE BOOL "" FORCE)
set(SMTG_ENABLE_VSTGUI_SUPPORT OFF CACHE BOOL "" FORCE)
set(SMTG_ENABLE_WAYLAND_SUPPORT OFF CACHE BOOL "" FORCE)

set(VST3_SDK_ROOT "${CMAKE_CURRENT_SOURCE_DIR}/vendor/vst3sdk")
add_subdirectory("${VST3_SDK_ROOT}" "${CMAKE_CURRENT_BINARY_DIR}/vst3sdk" EXCLUDE_FROM_ALL)

set(CHATDAW_VST3_SOURCES
    src/main.cpp
    src/render.cpp
    src/realtime.cpp
    src/gui.mm
    "${VST3_SDK_ROOT}/public.sdk/source/vst/hosting/module_mac.mm"
)

foreach(target_name IN ITEMS chatdaw-vst3-host chatdaw-vst3-probe chatdaw-vst3-gui)
    add_executable(${target_name} ${CHATDAW_VST3_SOURCES})
    target_compile_features(${target_name} PRIVATE cxx_std_17)
    target_include_directories(${target_name} PRIVATE "${VST3_SDK_ROOT}")
    target_link_libraries(${target_name} PRIVATE sdk_hosting "-framework Cocoa" "-framework CoreFoundation")
    set_source_files_properties(
        "${VST3_SDK_ROOT}/public.sdk/source/vst/hosting/module_mac.mm"
        PROPERTIES COMPILE_FLAGS "-fobjc-arc"
    )
endforeach()
