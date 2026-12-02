// Squircle Bot avatar rendering bundled origami animal presets, monogram tiles, or custom images
// (bots.readAvatar), with bottom-trailing status dot — 1:1 port of iOS BotAvatarView.swift.

import { botAvatarAnimalName } from '@kettu/kit';
import type { BotAvatar, BotAvatarPalette, BotStatus } from '@kettu/kit';
import type { ThemePalette } from '../theme/Palette';

export interface BotAvatarGradientColors {
  top: string;
  bottom: string;
  ink: string;
}

export function botAvatarGradient(pal: BotAvatarPalette, isDark: boolean): BotAvatarGradientColors {
  switch (pal) {
    case 'slate':
      return isDark
        ? { top: '#2B3038', bottom: '#1E2228', ink: '#CBD5E1' }
        : { top: '#E7EBF0', bottom: '#D3DBE4', ink: '#334155' };
    case 'sage':
      return isDark
        ? { top: '#1D392C', bottom: '#14291F', ink: '#7ED8AD' }
        : { top: '#DFEFE6', bottom: '#C8E3D5', ink: '#1F6B48' };
    case 'indigo':
      return isDark
        ? { top: '#252B4D', bottom: '#1A1F3B', ink: '#A5B4FC' }
        : { top: '#E5E8FF', bottom: '#CFD6FC', ink: '#3730A3' };
    case 'amber':
      return isDark
        ? { top: '#453216', bottom: '#30220E', ink: '#F6C775' }
        : { top: '#FCEFD6', bottom: '#F5DDAD', ink: '#925400' };
    case 'rose':
      return isDark
        ? { top: '#47232E', bottom: '#331720', ink: '#FDA4AF' }
        : { top: '#FBE4EA', bottom: '#F5C9D4', ink: '#BE123C' };
    case 'cyan':
      return isDark
        ? { top: '#1A3840', bottom: '#12282E', ink: '#67E8F9' }
        : { top: '#DFF3F7', bottom: '#C1E6EE', ink: '#0E7490' };
    case 'plum':
      return isDark
        ? { top: '#38244A', bottom: '#281836', ink: '#D8B4FE' }
        : { top: '#EFE4F8', bottom: '#DFC9F2', ink: '#7E22CE' };
    default: // fox
      return isDark
        ? { top: '#4A2616', bottom: '#33190E', ink: '#FFA47A' }
        : { top: '#FFE8DB', bottom: '#FAD3BF', ink: '#B33F0E' };
  }
}

export function botAvatarMedia(preset: string): Resource {
  switch (botAvatarAnimalName(preset)) {
    case 'owl': return $r('app.media.bot_avatar_owl');
    case 'penguin': return $r('app.media.bot_avatar_penguin');
    case 'bear': return $r('app.media.bot_avatar_bear');
    case 'rabbit': return $r('app.media.bot_avatar_rabbit');
    case 'shiba': return $r('app.media.bot_avatar_shiba');
    case 'cat': return $r('app.media.bot_avatar_cat');
    case 'koala': return $r('app.media.bot_avatar_koala');
    default: return $r('app.media.bot_avatar_fox');
  }
}

@Component
export struct BotAvatarView {
  @Prop avatar: BotAvatar;
  @Prop avatarSize: number = 44;
  @Prop status: BotStatus | '' = '';
  @Prop fallbackName: string = '';
  @Prop ground: string = '#FFFFFF';
  @Prop showReadyDot: boolean = false;
  @Prop customImageUrl: string = '';
  @Prop palette: ThemePalette;
  @Prop isDark: boolean = false;

  private radius(): number {
    return this.avatarSize * 0.265;
  }

  private paletteKey(): BotAvatarPalette {
    return this.avatar.palette ?? 'fox';
  }

  private initials(): string {
    const raw = (this.avatar.kind === 'monogram' ? (this.avatar.text ?? '') : '').trim();
    if (raw.length > 0) return raw.slice(0, 2).toUpperCase();
    const fallback = this.fallbackName.trim();
    return fallback.length > 0 ? fallback.slice(0, 1).toUpperCase() : 'B';
  }

  private dotColor(): string {
    if (this.status === 'needs_you') return this.palette.attDot;
    if (this.status === 'running') return this.palette.online;
    if (this.status === 'paused') return this.palette.disabled;
    if (this.status === 'idle' && this.showReadyDot) return this.palette.online;
    return '';
  }

  private dotSize(): number {
    return Math.max(8, Math.min(11, this.avatarSize * 0.24));
  }

  private dotOffset(): number {
    return Math.max(1.5, this.avatarSize * 0.045);
  }

  build() {
    Stack({ alignContent: Alignment.BottomEnd }) {
      Stack({ alignContent: Alignment.Center }) {
        if (this.avatar.kind === 'image' && this.customImageUrl.length > 0) {
          Image(this.customImageUrl)
            .width(this.avatarSize)
            .height(this.avatarSize)
            .objectFit(ImageFit.Cover)
            .scale({
              x: Math.max(1.0, Math.min(4.0, this.avatar.crop?.scale ?? 1.0)),
              y: Math.max(1.0, Math.min(4.0, this.avatar.crop?.scale ?? 1.0)),
            })
            .offset({
              x: (this.avatar.crop?.x ?? 0) * this.avatarSize,
              y: (this.avatar.crop?.y ?? 0) * this.avatarSize,
            });
        } else if (this.avatar.kind === 'monogram' || this.avatar.kind === 'image') {
          Text(this.initials())
            .fontSize(this.avatarSize * (this.initials().length > 1 ? 0.36 : 0.44))
            .fontWeight(FontWeight.Bold)
            .fontColor(botAvatarGradient(this.avatar.kind === 'image' ? 'slate' : this.paletteKey(), this.isDark).ink)
            .maxLines(1);
        } else {
          Image(botAvatarMedia(this.avatar.preset ?? 'architect'))
            .width(this.avatarSize)
            .height(this.avatarSize)
            .objectFit(ImageFit.Cover);
        }
      }
      .width(this.avatarSize)
      .height(this.avatarSize)
      .borderRadius(this.radius())
      .clip(true)
      .linearGradient({
        angle: 135,
        colors: [
          [botAvatarGradient(this.avatar.kind === 'image' ? 'slate' : this.paletteKey(), this.isDark).top, 0],
          [botAvatarGradient(this.avatar.kind === 'image' ? 'slate' : this.paletteKey(), this.isDark).bottom, 1],
        ],
      })
      .border({ width: 0.5, color: this.palette.line });

      if (this.dotColor().length > 0) {
        Stack({ alignContent: Alignment.Center }) {
          Column()
            .width(this.dotSize())
            .height(this.dotSize())
            .borderRadius(this.dotSize() / 2)
            .backgroundColor(this.dotColor());
        }
        .padding(2)
        .borderRadius((this.dotSize() + 4) / 2)
        .backgroundColor(this.ground)
        .offset({ x: this.dotOffset(), y: this.dotOffset() });
      }
    }
    .width(this.avatarSize)
    .height(this.avatarSize);
  }
}
