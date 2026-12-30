# 3D-VITA, in the browser

3D Visual Information To Audio. A sensory substitution device: it takes what a camera sees and turns it into sound you can place in the room around you.

This was my master thesis in 2014 ([original code](https://github.com/RCJurriaans/3DVITA)). Back then it needed a Kinect strapped to a pair of headphones, a Windows laptop and one second of patience per frame. This is the rebuild. It runs in a browser tab, uses the camera of whatever device you open it on, and the sound never stops.

## Try it

Open https://rcjurriaans.github.io/3dvita-web/, put on headphones and press Start. That link also works on a phone. (On an iPhone the silent switch mutes it, so flip that first.)

It starts on a test scene: a small room with a few coloured things moving around at known distances. Switch Source to Camera to use the real one.

To run it yourself:

```bash
npm start
```

Then open http://127.0.0.1:5180. There is no build step and nothing to install. The camera only works on localhost or over https.

```bash
npm test
```

## How it works

Same pipeline as the thesis, with one step added (4):

1. Grab a frame and shrink it to 160 pixels wide.
2. Cut it into superpixels (SLIC), patches of similar colour.
3. Describe every superpixel: colour, saturation, lightness, texture, depth.
4. Join neighbouring superpixels that are the same thing, so one thing is one voice.
5. Turn that description into a sound.
6. Place the sound where the thing is, in 3D, over headphones (HRTF).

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

I went through every algorithm in the old code. Some were fine, some were slow, and three turned out to be plain bugs.

**The three bugs**

- The old code placed a sound at `x * depth * c` without subtracting the centre of the image. So the middle of the picture was not in front of you, it was about 31 degrees to the right. In the thesis I measured that subjects turned 30 degrees to the right for the middle stimulus and wrote it up as "a slight bias to the right". It was this line. There is a test for it now.
- The notes were off by one. The thesis says yellow B♭4, green C5, blue D♯5. The code had a six-note table with an A4 in it that should not have been used, so it played yellow as A4, green as B♭4 and blue as C5. Yellow and green ended up a semitone apart, which sounds sour. The thesis table is the right one.
- Depth never reached the sound in metres. The depth image was rescaled to 0..1 and flipped for the bilateral filter and the screenshots, and that same image was then used as the distance. Everything sat between 0.6 and 1 m, with near things slightly further away than far things.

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

**A camera that moves**

Loudness follows change, and a camera in your hand changes everything all the time. Turn it and every patch got loud at once. So every frame it first works out how far the whole picture shifted, lays the previous frame on top with that shift, and only what still differs counts as change. Whatever all patches still have in common after that (rolling, zooming, the exposure jumping) is taken out too. Something that moves while you turn is still heard.

**One voice per thing**

A red wall is eight superpixels. Eight voices playing the same note from eight directions say no more than one voice in the middle, and they drown out the rest. Neighbouring superpixels with the same colour, the same colour votes, the same texture and the same distance now play as one voice. A patch of wall with a small green ball in it does not merge: its mean colour hides the ball, its colour votes do not. The Merge slider sets how alike they have to be, 0 turns it off.

**About the same volume, whatever happens**

One red ball in an empty room and a busy street used to differ by a factor of ten. Now the voices together always add up to about the same level. Too much is turned down at once, too little is turned up slowly and at most to double, so silence stays quiet. There is still a limiter behind it.

**Depth without a Kinect**

A webcam has no depth sensor. The replacement is [Depth Anything V2](https://github.com/DepthAnything/Depth-Anything-V2) (the small one), which estimates depth from a single image and runs in the browser on WebGPU. It runs in its own loop, slower than the colour pipeline, and the colour pipeline reads the latest map.

The first version used the model that gives relative depth. It knows what is in front of what, not how many metres away it is, so the nearest thing in view always counted as near. A wall at 2 m sounded far until you looked at an empty room, and then it sounded close.

It now uses the version that answers in metres (the indoor one, trained up to 20 m). There is no official build of that model for the browser, so I converted the official weights myself with `tools/convert-metric-depth.py`. The result is in `models/`, 50 MB at half precision. Compared with the original at four picture sizes it differs by about a millimetre. If a device cannot load it, the relative model is the fallback.

I looked at background versus foreground detection as well. It needs a camera that stands still, and this one is on your head, so that does not work.

## The experiment

Source has a third option: "Experiment: find the red thing". It is the location task from chapter 5 of the thesis, on yourself.

Something red is somewhere in a room that goes all the way around you. The picture is hidden. You turn until you think it is straight ahead and press the button. Turn by dragging, with the arrow keys, or on a phone by turning around yourself. After ten trials you get the same numbers as the thesis: how often it was in view when you pressed, what guessing would have scored, first five against last five, and a CSV.

One difference with 2014: you get to see how far off you were after every trial. The thesis gave no feedback and suggested adding it.

## Is the browser fast enough?

On a laptop, yes. On my MacBook the whole vision pipeline takes 2 to 6 ms per frame for 20 superpixels. The depth model takes 55 to 80 ms per depth frame on WebGPU, so roughly 15 depth updates per second next to full-rate colour. Without WebGPU it is about half a second per depth frame, on the smallest picture.

On my phone the first version was a bit laggy. Three things were done about that:

- The depth model runs in a worker. It used to run next to the camera loop, and for as long as one depth frame took, nothing else moved.
- The model looks at a smaller picture on a phone, and goes smaller by itself when a run takes more than a quarter of a second. On my laptop the first step down takes it from 75 to 40 ms.
- The camera loop is capped at 30 frames a second. A 120 Hz screen had it analyse every camera frame four times.

The line under the Start button says how it is doing: frames per second, milliseconds per frame, and how long and on what the depth model runs.

## What is not done

- The changes for the phone are not tried on a phone yet.
- The tests for a moving camera use a picture that slides sideways. A real hand also rolls and tilts.
- Depth in metres is checked against the original model in numbers, not against a tape measure. The model is trained on indoor scenes, so outside it will be off.
- Nobody has listened to it with the 2014 experiments in mind. The numbers say left is left and near is loud. Whether it feels like something is there is a different question.
- White balance. Warm room light pushes everything towards red and yellow, which made the 2014 experiment harder than it had to be.

## Layout

```
index.html, style.css   the page
src/main.js             frame loop and controls
src/sources.js          camera and test scene
src/experiment.js       the location task
src/color.js            sRGB to OKLab and HSV, hue to note bins
src/slic.js             superpixels
src/features.js         features per superpixel
src/motion.js           the camera's own movement, and what changed besides it
src/groups.js           superpixels that are one thing play as one voice
src/mapping.js          features to sound and position
src/synth-worklet.js    the synth, on the audio thread
src/audio.js            Web Audio graph, HRTF panners
src/depth.js            depth from one camera
src/depth-worker.js     the depth model, off the main thread
models/                 the depth model in metres, converted from the official weights
tools/                  the script that converted it
test/                   node tests for the vision and mapping code
```
