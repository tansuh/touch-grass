/*
 * Keeps video and sound off while the app covers the page, inside instagram.com. It is part of
 * `page-script.ts`. Covering the page does not stop it by itself.
 */

/** iPhone's own full screen and picture in picture, which play on top of the app. */
type ApplePlayer = {
  webkitPresentationMode?: string;
  webkitSetPresentationMode?(mode: 'inline'): void;
};

const isPlaying = (media: HTMLMediaElement) => !media.paused && !media.ended;

type Place = { path: string; inReels: boolean };
type Options = {
  isInReels(): boolean;
  isOnScreen(element: Element): boolean;
  /** Whether another page is about to replace this one. */
  isLeaving(): boolean;
};

/** Returns a function that starts and ends the hold. */
export function createMediaHold({ isInReels, isOnScreen, isLeaving }: Options) {
  const { play } = HTMLMediaElement.prototype;
  // What plays without being in the document, such as `new Audio()`. Nothing else can find those.
  const detached = new Set<HTMLMediaElement>();
  let isHeld = false;
  let place: Place = { path: '', inReels: false };
  let stopped: { media: HTMLMediaElement; wasConnected: boolean }[] = [];
  // Videos that tried to start during the hold, and where the page was then. The last one comes last.
  const refused = new Map<HTMLVideoElement, Place>();
  let timer = 0;

  HTMLMediaElement.prototype.play = function () {
    if (isHeld) {
      refuse(this);
      // What the browser does when it does not allow playing.
      return Promise.reject(new DOMException('Playing is not allowed now.', 'NotAllowedError'));
    }
    if (!this.isConnected) {
      for (const media of detached) if (!isPlaying(media)) detached.delete(media);
      detached.add(this);
    }
    return play.call(this);
  };

  const findPlaying = () => {
    const inPage = document.querySelectorAll<HTMLMediaElement>('video,audio');
    return Array.from(new Set([...inPage, ...detached])).filter(isPlaying);
  };
  const findPlace = () => ({ path: location.pathname, inReels: isInReels() });
  // The address of a list of reels changes to that of the reel on the screen.
  const isStillAt = ({ path, inReels }: Place) =>
    !isLeaving() && (path === location.pathname || (inReels && isInReels()));

  function refuse(media: HTMLMediaElement) {
    media.pause();
    if (!(media instanceof HTMLVideoElement)) return;
    refused.delete(media);
    refused.set(media, findPlace());
  }

  // Media with the autoplay attribute starts without calling `play`.
  for (const name of ['play', 'playing']) {
    window.addEventListener(
      name,
      (event) => {
        // The event can come after the page paused the video again.
        const media = event.target as HTMLMediaElement;
        if (isHeld && !media.paused) refuse(media);
      },
      true,
    );
  }

  function closePlayers() {
    for (const video of document.querySelectorAll('video')) {
      const player = video as ApplePlayer;
      if ((player.webkitPresentationMode ?? 'inline') === 'inline') continue;
      player.webkitSetPresentationMode?.('inline');
    }
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    if (document.pictureInPictureElement) document.exitPictureInPicture().catch(() => {});
  }

  return function hold(on: boolean) {
    if (on === isHeld) return;
    isHeld = on;
    if (on) {
      place = findPlace();
      stopped = findPlaying().map((media) => ({ media, wasConnected: media.isConnected }));
      for (const { media } of stopped) media.pause();
      timer = window.setInterval(() => findPlaying().forEach(refuse), 1000);
      closePlayers();
      // Closes the keyboard.
      (document.activeElement as HTMLElement | null)?.blur?.();
      return;
    }
    clearInterval(timer);
    const start = (media: HTMLMediaElement) => void media.play().catch(() => {});
    for (const { media, wasConnected } of stopped) {
      // The page may have moved on, or removed a video that would then play unseen.
      if (!isStillAt(place) || media.isConnected !== wasConnected) continue;
      // A sound can belong to a reel that is gone, and is never on the screen.
      const isVideo = wasConnected && media instanceof HTMLVideoElement;
      if (isVideo ? isOnScreen(media) : place.path === location.pathname) start(media);
    }
    // Only one, as the page may have tried several, such as the next reel.
    const last = Array.from(refused)
      .reverse()
      .find(([video, at]) => video.isConnected && isOnScreen(video) && isStillAt(at));
    if (last) start(last[0]);
    stopped = [];
    refused.clear();
  };
}
