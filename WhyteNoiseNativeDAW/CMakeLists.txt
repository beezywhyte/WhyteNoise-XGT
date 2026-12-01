cmake_minimum_required(VERSION 3.22)
project(WhyteNoiseNativeDAW VERSION 1.0.0)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

include(FetchContent)
FetchContent_Declare(
    JUCE
    GIT_REPOSITORY https://github.com/juce-framework/JUCE.git
    GIT_TAG 9.0.6
)
FetchContent_MakeAvailable(JUCE)

juce_add_gui_app(WhyteNoiseNativeDAW
    PRODUCT_NAME "WhyteNoise-X Native DAW"
    COMPANY_NAME "WhyteNoiseXAudio"
)

target_sources(WhyteNoiseNativeDAW PRIVATE
    Source/Main.cpp
    Source/MainComponent.h
    Source/MainComponent.cpp
)

target_compile_definitions(WhyteNoiseNativeDAW PRIVATE
    JUCE_WEB_BROWSER=0
    JUCE_USE_CURL=0
    JUCE_APPLICATION_NAME_STRING="$<TARGET_PROPERTY:WhyteNoiseNativeDAW,JUCE_PRODUCT_NAME>"
    JUCE_APPLICATION_VERSION_STRING="$<TARGET_PROPERTY:WhyteNoiseNativeDAW,JUCE_VERSION>"
    JUCE_PLUGINHOST_VST3=1
    JUCE_WASAPI=1
    JUCE_DIRECTSOUND=1
    # Set JUCE_ASIO=1 and point to Steinberg ASIO SDK if you want ASIO support
)

target_link_libraries(WhyteNoiseNativeDAW PRIVATE
    juce::juce_audio_basics
    juce::juce_audio_devices
    juce::juce_audio_formats
    juce::juce_audio_processors
    juce::juce_audio_utils
    juce::juce_dsp
    juce::juce_gui_extra
)
