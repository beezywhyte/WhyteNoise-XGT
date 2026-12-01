// WhyteNoise-X Native — MainComponent.h
//
// VST3-host component for the native WhyteNoise-X starter app (WhyteNoiseNativeDAW/).
// Supplied with the AI Studio upload (see README) — explicit JUCE module
// includes, which is the correct form for a CMake build (there is no
// generated JuceHeader.h under CMake; that is a Projucer thing).
#pragma once
#include <juce_audio_utils/juce_audio_utils.h>
#include <juce_audio_processors/juce_audio_processors.h>
#include <juce_dsp/juce_dsp.h>

class MainComponent : public juce::AudioAppComponent
{
public:
    MainComponent();
    ~MainComponent() override;

    void prepareToPlay (int samplesPerBlockExpected, double sampleRate) override;
    void getNextAudioBlock (const juce::AudioSourceChannelInfo& bufferToFill) override;
    void releaseResources() override;

    void paint (juce::Graphics& g) override;
    void resized() override;

private:
    void openAudioSettings();
    void loadSelectedVST3();
    void openPluginWindow();

    // VST3 Plugin Host Engine
    juce::AudioPluginFormatManager formatManager;
    juce::KnownPluginList knownPlugins;
    std::unique_ptr<juce::PluginListComponent> pluginListUI;
    std::unique_ptr<juce::AudioPluginInstance> activePlugin;
    std::unique_ptr<juce::DocumentWindow> pluginEditorWindow;
    juce::SpinLock audioLock;

    // Built-in Master Gain & MIDI Keyboard
    juce::MidiKeyboardState keyboardState;
    juce::MidiKeyboardComponent keyboardComponent { keyboardState, juce::MidiKeyboardComponent::horizontalKeyboard };
    juce::MidiMessageCollector midiCollector;

    double currentSampleRate = 44100.0;
    int currentBlockSize = 512;

    // Transport & Host UI Controls
    juce::TextButton btnAudioSettings { "Audio / MIDI Settings" };
    juce::TextButton btnLoadPlugin    { "Load Selected VST3" };
    juce::TextButton btnShowEditor    { "Open VST3 UI" };
    juce::Label statusLabel           { {}, "Scan your C:\\Program Files\\Common Files\\VST3 folder below, then select & load any VST3 instrument or effect." };

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR (MainComponent)
};
