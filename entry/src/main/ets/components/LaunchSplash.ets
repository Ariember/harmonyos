// Animated launch splash: the motion bridge between the static system start window
// and the app. The start window shows start_window_icon.png — the bare fox head on
// transparency — but the system normalizes the bitmap to a device-dependent width we
// cannot reproduce exactly (measured ~1.42x the splash resting size and lower on screen).
// So instead of pretending frame one is identical, the splash picks the fox up exactly
// where the window left it and SETTLES it into place: the motion itself is the continuity.
//
// Continuity into onboarding: the welcome screen's snow stage holds the same fox artwork,
// frame-centered at 228 vp below the screen top in a 196 vp square. When onboarding
// follows (first run), the splash fox flies onto that exact spot and scale before the
// stage fades out, so the unmount reveals identical pixels underneath — the fox appears
// to travel from splash into the scene. Without onboarding (repeat users) it dissolves
// upward instead.
//
// Choreography (times from appear):
//    30ms  the fox settles from the start window's larger size into place, slight overshoot
//    40ms  warm radial washes bloom; the glow swells once in counterphase
//   480ms  serif "Kettu" wordmark fades up
//   600ms  tagline fades up
//  1220ms  words fade away
//  1300ms  the fox flies onto the snow stage's fox (or dissolves up on repeat launches)
//  1600ms  the whole stage zooms slightly while fading over the live app beneath
//  2020ms  unmount (onDone)
//
// No generated bitmaps in the scene itself — glows are vector radial gradients.

import { display } from '@kit.ArkUI';
import { SERIF_FONT_FAMILY } from '../theme/Typography';

// Snow-stage fox geometry in WelcomeView: FOX_SIZE square, center x, head-center 228 vp
// below the screen top; both splash and stage draw the same 1024px asset with Contain.
const SNOW_FOX_SIZE: number = 196;
const SNOW_HEAD_CENTER_Y: number = 228;

@Component
export struct LaunchSplash {
  tagline: string = '';
  dark: boolean = false;
  // True when the first-run onboarding snow stage renders beneath: the fox lands on it.
  landsInSnow: boolean = false;
  onDone: () => void = () => {};

  // Exit driver on the root: the whole stage zooms gently while fading out.
  @State rootOpacity: number = 1;
  @State rootScale: number = 1;
  // Ambient washes.
  @State washWarmOpacity: number = 0;
  @State washWarmScale: number = 0.45;
  @State washRoseOpacity: number = 0;
  @State washRoseScale: number = 0.45;
  // The fox is present from frame one, picked up at the start window's measured geometry
  // (1.42x resting scale, 41 vp lower) and settled into place — the motion is the handoff.
  @State foxOpacity: number = 1;
  @State foxScale: number = 1.42;
  @State foxLift: number = 41;
  @State breath: number = 1;
  // Words.
  @State wordOpacity: number = 0;
  @State wordLift: number = 14;
  @State wordScale: number = 0.94;
  @State tagOpacity: number = 0;
  @State tagLift: number = 10;
  // Screen size in vp for pixel-exact radial washes (string percentages misrender as a
  // centered box on this API level). Cached in aboutToAppear: build() may hold no statements.
  @State screenW: number = 390;
  @State screenH: number = 844;

  // Vertical travel (vp) from screen center to the snow fox frame center, negative is up.
  private snowFoxDy(): number {
    try {
      const d = display.getDefaultDisplaySync();
      const heightVp = d.height / Math.max(1, d.densityPixels);
      return SNOW_HEAD_CENTER_Y - heightVp / 2;
    } catch {
      return -230;
    }
  }

  aboutToAppear(): void {
    try {
      const d = display.getDefaultDisplaySync();
      const density = Math.max(1, d.densityPixels);
      this.screenW = d.width / density;
      this.screenH = d.height / density;
    } catch {
      // Keep the phone-sized defaults.
    }
    setTimeout(() => this.foxSettles(), 30);
    setTimeout(() => this.bloom(), 40);
    setTimeout(() => this.wordsEnter(), 480);
    setTimeout(() => this.wordsExit(), 1220);
    setTimeout(() => this.foxFlies(), 1300);
    setTimeout(() => this.exit(), 1600);
    setTimeout(() => this.onDone(), 2020);
  }

  private foxSettles(): void {
    // Shrink into place with a gentle overshoot; the single glow swell rides along.
    this.getUIContext().keyframeAnimateTo({ iterations: 1 }, [
      {
        duration: 480,
        curve: Curve.EaseOut,
        event: () => {
          this.foxScale = 0.96;
          this.foxLift = -2;
          this.washWarmScale = 1.05;
        },
      },
      {
        duration: 220,
        curve: Curve.EaseInOut,
        event: () => {
          this.foxScale = 1;
          this.foxLift = 0;
          this.washWarmScale = 1;
        },
      },
    ]);
  }

  private bloom(): void {
    // Opacity only — the warm wash's scale swells with the fox settle, not here.
    animateTo({ duration: 780, curve: Curve.EaseOut }, () => {
      this.washWarmOpacity = 1;
      this.washRoseOpacity = 1;
    });
  }

  private wordsEnter(): void {
    animateTo({ duration: 450, curve: Curve.EaseOut }, () => {
      this.wordOpacity = 1;
      this.wordLift = 0;
      this.wordScale = 1;
    });
    setTimeout(() => {
      animateTo({ duration: 440, curve: Curve.EaseOut }, () => {
        this.tagOpacity = 1;
        this.tagLift = 0;
      });
    }, 120);
  }

  private wordsExit(): void {
    animateTo({ duration: 260, curve: Curve.EaseIn }, () => {
      this.wordOpacity = 0;
      this.tagOpacity = 0;
    });
  }

  private foxFlies(): void {
    if (this.landsInSnow) {
      // Onto the snow-stage fox: same asset, so exact scale and position make the final
      // unmount a no-op visually. Ending opacity stays 1 — the twin underneath takes over.
      animateTo({ duration: 420, curve: Curve.EaseInOut }, () => {
        this.foxScale = SNOW_FOX_SIZE / 190;
        this.foxLift = this.snowFoxDy();
        this.breath = 1;
      });
    } else {
      animateTo({ duration: 380, curve: Curve.EaseIn }, () => {
        this.foxScale = 0.88;
        this.foxLift = -48;
        this.foxOpacity = 0;
      });
    }
  }

  private exit(): void {
    // A restrained zoom: the landed fox keeps near the snow twin's exact scale.
    animateTo({ duration: 420, curve: Curve.EaseIn }, () => {
      this.rootOpacity = 0;
      this.rootScale = 1.03;
    });
  }

  build() {
    Stack({ alignContent: Alignment.Center }) {
      // Ambient washes: soft radial glows blooming behind the fox.
      Column()
        .width('100%')
        .height('100%')
        .radialGradient({
          center: [this.screenW * 0.5, this.screenH * 0.47],
          radius: Math.max(this.screenW, this.screenH) * 0.62,
          colors: [[this.dark ? '#5CFF6B2B' : '#45FF6B2B', 0], ['#00FF6B2B', 1]],
        })
        .opacity(this.washWarmOpacity)
        .scale({ x: this.washWarmScale, y: this.washWarmScale });
      Column()
        .width('100%')
        .height('100%')
        .radialGradient({
          center: [this.screenW * 0.5, this.screenH * 0.52],
          radius: Math.max(this.screenW, this.screenH) * 0.8,
          colors: [[this.dark ? '#40F2581B' : '#2BF2581B', 0], ['#00F2581B', 1]],
        })
        .opacity(this.washRoseOpacity)
        .scale({ x: this.washRoseScale, y: this.washRoseScale });

      // The fox alone owns screen center — it IS the start window's icon, so exact
      // centering makes the system handoff invisible, and its flight math stays honest.
      Image($r('app.media.onboarding_fox'))
        .width(190)
        .height(190)
        .objectFit(ImageFit.Contain)
        .opacity(this.foxOpacity)
        .translate({ y: this.foxLift })
        .scale({ x: this.foxScale * this.breath, y: this.foxScale * this.breath });

      // Words float below the fox: half the fox, the word gap and rough text height.
      Column() {
        Text('Kettu')
          .fontFamily(SERIF_FONT_FAMILY)
          .fontSize(34)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.dark ? '#F3EDE7' : '#1F1F1F')
          .letterSpacing(1)
          .opacity(this.wordOpacity)
          .translate({ y: this.wordLift })
          .scale({ x: this.wordScale, y: this.wordScale });

        if (this.tagline.length > 0) {
          Text(this.tagline)
            .fontSize(13)
            .fontColor(this.dark ? '#8A7F75' : '#9A8F88')
            .margin({ top: 10 })
            .opacity(this.tagOpacity)
            .translate({ y: this.tagLift });
        }
      }
      .alignItems(HorizontalAlign.Center)
      .translate({ y: 190 / 2 + 26 + 26 });
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.dark ? '#161210' : '#FFFFFF')
    .opacity(this.rootOpacity)
    .scale({ x: this.rootScale, y: this.rootScale });
  }
}
