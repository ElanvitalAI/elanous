# Voice scene fixtures

The PCM WAVs were generated once with eSpeak NG 1.52's local synthesizer (22050 Hz, mono, 16-bit):

```
espeak-ng -v ko -w korean-browser-command.wav '엘라누스, 브라우저 열어줘'
espeak-ng -v en-us -w screen-task.wav ':screen Notes: create a note'
```

The simulator feeds these audio bytes to a deterministic stand-in for the browser's Web Speech recognizer, which maps only their SHA-256 fingerprints to fixed transcripts. This tests the shipped recognition-result and command path, not the accuracy of a real speech recognition model. The screen-task utterance preserves the pre-existing screen-gate check; the browser-command utterance supplies the Korean sound for the promise.
