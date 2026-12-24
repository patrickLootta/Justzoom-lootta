<img src="icons/128.png" width="96" alt="">

# Justzoom-lootta

Zoom any web page with **Alt + mouse wheel**, like a laptop touchpad pinch.
The page is magnified around the cursor and its layout doesn't change, unlike Ctrl + wheel.

Works in Edge, Chrome and other Chromium browsers (version 118 or newer). Firefox is not supported.

## Install

1. Download this repository and keep the folder somewhere permanent.
2. Open `edge://extensions` or `chrome://extensions`.
3. Turn on **Developer mode**.
4. Click **Load unpacked** and choose the folder.
5. Refresh any tabs that were already open.

## Settings

Click the extension icon to change:

- **Speed:** 0.25x to 3x
- **Zoom this page:** 100% to 400%, with a reset button
- **Zoom with:** Alt or Shift

## The "started debugging this browser" bar

Extensions can only reach the browser's real pinch zoom through the `debugger`
permission, so the browser shows this bar while you zoom. It goes away about a
minute after the last zoom. The extension uses the permission only to set the
zoom level.

Starting the browser with `--silent-debugger-extension-api` hides the bar, but it
hides it for every extension, so use it only if you trust all of them.

## Privacy

Nothing is collected or sent. Only your speed and key choice are saved, on your computer.
