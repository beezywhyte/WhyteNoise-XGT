// WhyteNoise-X Native — MainComponent.cpp
//
// VST3-host component: scans VST3 plugins, loads ONE at a time, plays it
// from the on-screen MIDI keyboard, and shows its editor window.
//
// Cleaned up from the AI Studio upload (ai_studio_code.cpp):
//  - The header supplied with the upload (MainComponent.h) now does the
//    work: keyboardComponent is built from keyboardState in-class, and
//    the buttons / status label carry their labels from the header, so
//    the constructor no longer sets them.
//  - ~MainComponent() now stops the audio thread FIRST, then destroys the
//    editor window, then the plugin. The upload destroyed the editor
//    window before shutdownAudio() and nulled the plugin afterwards.
//  - openPluginWindow() now brings an existing editor window to the
//    front instead of building a second window around the same editor
//    (the old code destroyed the first window — and its editor — while
//    handing the dangling editor to the new window).
// Everything else (audio path, looper-free single-plugin design) is
// unchanged from the upload.
#include "MainComponent.h"

MainComponent::MainComponent()
{
    // Register VST3 Host Format (enabled via JUCE_PLUGINHOST_VST3=1)
    formatManager.addDefaultFormats();

    pluginListUI = std::make_unique<juce::PluginListComponent> (
        formatManager, knownPlugins, juce::File(), nullptr, true);

    addAndMakeVisible (btnAudioSettings);
    addAndMakeVisible (btnLoadPlugin);
    addAndMakeVisible (btnShowEditor);
    addAndMakeVisible (statusLabel);
    addAndMakeVisible (*pluginListUI);
    addAndMakeVisible (keyboardComponent);

    btnAudioSettings.onClick = [this] { openAudioSettings(); };
    btnLoadPlugin.onClick    = [this] { loadSelectedVST3(); };
    btnShowEditor.onClick    = [this] { openPluginWindow(); };

    keyboardState.addListener (&midiCollector);

    // 2 inputs (Mic/Guitar) -> 2 outputs (Stereo Speakers)
    setAudioChannels (2, 2);
}

MainComponent::~MainComponent()
{
    // Stop the audio thread FIRST: nothing may touch activePlugin or the
    // editor window after this point, and the plugin must only be
    // destroyed once no audio callback can be running.
    shutdownAudio();
    pluginEditorWindow = nullptr;
    activePlugin = nullptr;
    keyboardState.removeListener (&midiCollector);
}

void MainComponent::prepareToPlay (int samplesPerBlockExpected, double sampleRate)
{
    currentSampleRate = sampleRate;
    currentBlockSize  = samplesPerBlockExpected;
    midiCollector.reset (sampleRate);

    const juce::SpinLock::ScopedLockType lock (audioLock);
    if (activePlugin != nullptr)
        activePlugin->prepareToPlay (sampleRate, samplesPerBlockExpected);
}

void MainComponent::getNextAudioBlock (const juce::AudioSourceChannelInfo& bufferToFill)
{
    juce::MidiBuffer incomingMidi;
    midiCollector.removeNextBlockOfMessages (incomingMidi, bufferToFill.numSamples);

    const juce::SpinLock::ScopedTryLockType lock (audioLock);
    if (lock.isLocked() && activePlugin != nullptr)
    {
        juce::AudioBuffer<float> slice (
            bufferToFill.buffer->getArrayOfWritePointers(),
            bufferToFill.buffer->getNumChannels(),
            bufferToFill.startSample,
            bufferToFill.numSamples);

        activePlugin->processBlock (slice, incomingMidi);
    }
    else
    {
        bufferToFill.clearActiveBufferRegion();
    }
}

void MainComponent::releaseResources()
{
    const juce::SpinLock::ScopedLockType lock (audioLock);
    if (activePlugin != nullptr)
        activePlugin->releaseResources();
}

void MainComponent::loadSelectedVST3()
{
    auto idx = pluginListUI->getTableListBox().getSelectedRow();
    auto types = knownPlugins.getTypes();
    if (! juce::isPositiveAndBelow (idx, types.size()))
    {
        statusLabel.setText ("Select a scanned VST3 plugin from the list first.", juce::dontSendNotification);
        return;
    }

    auto desc = types[idx];
    statusLabel.setText ("Loading " + desc.name + "...", juce::dontSendNotification);

    formatManager.createPluginInstanceAsync (desc, currentSampleRate, currentBlockSize,
        [this, desc] (std::unique_ptr<juce::AudioPluginInstance> instance, const juce::String& error)
        {
            if (instance == nullptr)
            {
                statusLabel.setText ("Failed to load VST3: " + error, juce::dontSendNotification);
                return;
            }

            instance->prepareToPlay (currentSampleRate, currentBlockSize);
            {
                const juce::SpinLock::ScopedLockType lock (audioLock);
                pluginEditorWindow = nullptr;
                activePlugin = std::move (instance);
            }
            statusLabel.setText ("Active VST3: " + desc.name + " (Play MIDI keyboard below!)", juce::dontSendNotification);
            openPluginWindow();
        });
}

void MainComponent::openPluginWindow()
{
    if (activePlugin == nullptr) return;

    // Re-use the existing window — creating a second DocumentWindow
    // around the same editor would destroy the first window (and its
    // editor) while the new one still points at it.
    if (pluginEditorWindow != nullptr)
    {
        pluginEditorWindow->toFront (true);
        return;
    }

    if (auto* editor = activePlugin->createEditorIfNeeded())
    {
        pluginEditorWindow = std::make_unique<juce::DocumentWindow> (
            activePlugin->getName(), juce::Colours::darkgrey, juce::DocumentWindow::closeButton);
        pluginEditorWindow->setContentOwned (editor, true);
        pluginEditorWindow->centreWithSize (editor->getWidth(), editor->getHeight());
        pluginEditorWindow->setVisible (true);
    }
}

void MainComponent::openAudioSettings()
{
    auto* selector = new juce::AudioDeviceSelectorComponent (
        deviceManager, 0, 2, 0, 2, true, true, true, false);
    selector->setSize (520, 420);

    juce::DialogWindow::LaunchOptions o;
    o.content.setOwned (selector);
    o.dialogTitle = "Windows Audio / MIDI Device Settings";
    o.dialogBackgroundColour = juce::Colour (0xff141822);
    o.escapeKeyTriggersCloseButton = true;
    o.useNativeTitleBar = true;
    o.launchAsync();
}

void MainComponent::paint (juce::Graphics& g)
{
    g.fillAll (juce::Colour (0xff0c0f16));
}

void MainComponent::resized()
{
    auto area = getLocalBounds().reduced (10);
    auto topBar = area.removeFromTop (36);
    btnAudioSettings.setBounds (topBar.removeFromLeft (170).reduced (3));
    btnLoadPlugin.setBounds    (topBar.removeFromLeft (155).reduced (3));
    btnShowEditor.setBounds    (topBar.removeFromLeft (125).reduced (3));
    statusLabel.setBounds      (topBar.reduced (4));

    area.removeFromTop (6);
    keyboardComponent.setBounds (area.removeFromBottom (100));
    area.removeFromBottom (6);
    pluginListUI->setBounds (area);
}
