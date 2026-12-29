# 3D-VITA, in the browser

3D Visual Information To Audio. A sensory substitution device: it takes what a camera sees and turns it into sound you can place in the room around you.

This was my master thesis in 2014 ([original code](https://github.com/RCJurriaans/3DVITA)). Back then it needed a Kinect strapped to a pair of headphones, a Windows laptop and one second of patience per frame. This is the rebuild. It runs in a browser tab, uses the camera of whatever device you open it on, and the sound never stops.

## Try it

```bash
npm start
```

Open http://127.0.0.1:5180, put on headphones and press Start. There is no build step and nothing to install.

It starts on a test scene: a small room with a few coloured things moving around at known distances. Switch Source to Camera to use the real one. The camera only works on localhost or over https, so to try it on a phone the page has to be hosted somewhere.

```bash
npm test
```

## How it works

Same pipeline as the thesis, five steps:

1. Grab a frame and shrink it to 160 pixels wide.
2. Cut it into superpixels (SLIC), patches of similar colour.
3. Describe every superpixel: colour, saturation, lightness, texture, depth.
4. Turn that description into a sound.
5. Place the sound where the superpixel is, in 3D, over headphones (HRTF).

The mapping from picture to sound is still the one from the thesis:

| What you see | What you hear |
| --- | --- |
| Colour | Note. Red G4, yellow B♭4, green C5, blue E♭5, pink F5 |
| Lightness | Octave. Dark is low, light is high |
| Saturation | Low-pass filter. Vivid is bright and open, washed out is muffled |
| Texture | Noise |
| Position and depth | Where the sound is around your head |

The five notes are the colours' light frequencies moved down 40 octaves. Together they are E♭ major pentatonic, so whatever mix of colours is in view, it never sounds wrong.

## What changed since 2014

I went through every algorithm in the old code. Some were fine, some were slow, and two turned out to be plain bugs.

**The two bugs**

- The old code placed a sound at `x * depth * c` without subtracting the centre of the image. So the middle of the picture was not in front of you, it was about 31 degrees to the right. In the thesis I measured that subjects turned 30 degrees to the right for the middle stimulus and wrote it up as "a slight bias to the right". It was this line. There is a test for it now.
- The thesis says blue is D♯5. The code played D♭5, a semitone above green's C5. Green and blue next to each other sounded sour. The thesis table is the right one.

**Segmentation**

SLIC stays, but it now runs on a small frame and keeps its cluster centres from one frame to the next. One iteration per frame is enough, where the old version did five from scratch plus a recursive clean-up pass. It also takes depth into account when there is depth, which was a TODO in 2014.

Keeping the centres has a second effect that matters more than the speed. Superpixel 7 is the same patch of the world in this frame and the next. That is what makes continuous sound possible.

**Sound**

- Every superpixel has a voice that never stops. The frame loop only moves its parameters and the voice glides to them. In 2014 every frame rendered a one-second sample per superpixel and then waited for it to finish playing.
- The old low-pass filter did almost nothing to the timbre. The notes were pure sine waves, and a sine through a low-pass only gets quieter. The notes now have overtones, so saturation really changes how the sound is coloured.
- Lightness was three hard classes: octave down, normal, octave up. With continuous sound a patch on the threshold would jump an octave back and forth. The octaves now cross-fade.
- Grey, white and black have no hue. The old code gave them a note anyway, from whatever the camera noise said. They now play noise only.
- Two patches of the same colour used to play the exact same wave, and the ear fuses identical signals into one source somewhere in between. Every voice is now a few cents out of tune with the others.
- Things that are closer pulse faster, like a parking sensor. Distance is hard to hear from HRTF alone, and the repeated onsets also make a sound easier to place.

**Loudness**

Twenty drones at once is a wall of chord. The subjects in 2014 worked this out themselves: around the fourth trial they all stopped listening for "the red sound" and started listening for contrast and change. So that is what the system does now. A patch that looks like the rest of the view and does not change fades to a floor, the way a sense adapts. A patch that stands out or changes gets loud. The centre of the view is a bit louder than the edges.

**Depth without a Kinect**

A webcam has no depth sensor. The replacement is [Depth Anything V2](https://github.com/DepthAnything/Depth-Anything-V2) (the small one), which estimates depth from a single image and runs in the browser on WebGPU. It runs in its own loop, slower than the colour pipeline, and the colour pipeline reads the latest map.

The catch is that it gives relative depth. It knows what is in front of what, not how many metres away it is. So the nearest thing in view always counts as near.

I looked at background versus foreground detection as well. It needs a camera that stands still, and this one is on your head, so that does not work.

## Is the browser fast enough?

Yes. On my MacBook the whole vision pipeline takes 2 to 3 ms per frame for 20 superpixels. The depth model takes around 80 ms per depth frame on WebGPU, so roughly 12 depth updates per second next to full-rate colour.

## What is not done

- I have not tested it with a real camera yet, only with the test scene. The depth model was run by hand on a frame of the test scene, not as part of the live camera loop.
- Not tried on a phone.
- Nobody has listened to it with the 2014 experiments in mind. The numbers say left is left and near is loud. Whether it feels like something is there is a different question.
- White balance. Warm room light pushes everything towards red and yellow, which made the 2014 experiment harder than it had to be.
- The localisation experiment from the thesis could be built in as a small game, with a score.

## Layout

```
index.html, style.css   the page
src/main.js             frame loop and controls
src/sources.js          camera and test scene
src/color.js            sRGB to OKLab and HSV, hue to note bins
src/slic.js             superpixels
src/features.js         features per superpixel
src/mapping.js          features to sound and position
src/synth-worklet.js    the synth, on the audio thread
src/audio.js            Web Audio graph, HRTF panners
src/depth.js            depth from one camera
test/                   node tests for the vision and mapping code
```
