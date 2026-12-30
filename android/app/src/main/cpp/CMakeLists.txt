cmake_minimum_required(VERSION 3.22.1)
project(ots3native CXX)

# android/libnode/ is filled by `npm run android:prepare` (nodejs-mobile 18.20.4).
set(LIBNODE_DIR ${CMAKE_SOURCE_DIR}/../../../../libnode)

add_library(ots3native SHARED native-lib.cpp)
target_include_directories(ots3native PRIVATE ${LIBNODE_DIR}/include/node)

# Imported prebuilt library: the Android Gradle plugin packages it into the APK.
add_library(libnode SHARED IMPORTED)
set_target_properties(libnode PROPERTIES IMPORTED_LOCATION ${LIBNODE_DIR}/bin/${ANDROID_ABI}/libnode.so)

find_library(log-lib log)
target_link_libraries(ots3native libnode ${log-lib})
