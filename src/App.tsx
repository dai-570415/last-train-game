import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

type GameScreen = 'TITLE' | 'PLAYING' | 'GAME_OVER' | 'VICTORY';
type StationPhase = 'ARRIVING' | 'BOARDING' | 'CLOSING' | 'TRAVELING' | 'TERMINAL_ARRIVAL';
type EntityKind = 'civilian' | 'infected' | 'hostile';
type AmbientType = 'normal' | 'mist' | 'hospital' | 'storm' | 'blackout' | 'sanctuary';

interface SpawnSpec {
  id: string;
  kind: EntityKind;
  spawnAt: number;
  speed: number;
  lane: number;
  quote: string;
  mimicRevealAt?: number;
  variant: number;
}

interface ActiveEntity extends SpawnSpec {
  progress: number; // 0 (far platform) -> 1 (train door threshold)
  status: 'approaching' | 'boarded' | 'blocked';
  gaitPhase: number;
}

interface StationConfig {
  index: number; // 1..8
  name: string;
  nextName: string;
  timeLimit: number;
  ambient: AmbientType;
  warningNote: string;
  spawns: SpawnSpec[];
  isTerminal?: boolean;
}

interface EventBanner {
  id: number;
  text: string;
  tone: 'safe' | 'warn' | 'danger' | 'closecall';
}

interface GameStats {
  rescued: number;
  missed: number;
  closeCalls: number;
  hostilesBoarded: number;
  cabinOrder: number; // 0..100
  reachedStation: number;
  gameOverReason: string;
}

const MAX_CAPACITY = 16;
const TOTAL_STATIONS = 8;

const DOOR_X = 225;
const DOOR_Y = 76;
const DOOR_W = 350;
const DOOR_H = 382;

// const ASSETS = {
//   platformMidnight: '/src/assets/images/platform_facing_midnight_1797247030592.jpg',
//   platformSanctuary: '/src/assets/images/platform_facing_sanctuary_1797247030744.jpg',
//   trainInteriorFrame: '/src/assets/images/train_interior_frame_1797247030577.jpg',
//   trainDoorPanel: '/src/assets/images/train_door_panel_1797247030263.jpg',
//   civilianOffice: '/src/assets/images/char_civilian_office_1797246684973.jpg',
//   civilianCommuter: '/src/assets/images/char_civilian_commuter_1797246684041.jpg',
//   hostileThug: '/src/assets/images/char_hostile_thug_1797246685365.jpg',
//   zombieInfected: '/src/assets/images/char_zombie_infected_1797246686196.jpg',
//   titleKeyArt: '/src/assets/images/title_keyart_train_1797247673282.jpg',
//   gameOverKeyArt: '/src/assets/images/gameover_keyart_breach_1797247673188.jpg',
//   victoryKeyArt: '/src/assets/images/victory_keyart_sanctuary_1797247673045.jpg',
// } as const;

import platformMidnightImg from '/src/assets/images/platform_facing_midnight_1797247030592.jpg';
import platformSanctuaryImg from '/src/assets/images/platform_facing_sanctuary_1797247030744.jpg';
import trainInteriorFrameImg from '/src/assets/images/train_interior_frame_1797247030577.jpg';
import trainDoorPanelImg from '/src/assets/images/train_door_panel_1797247030263.jpg';
import civilianOfficeImg from '/src/assets/images/char_civilian_office_1797246684973.jpg';
import civilianCommuterImg from '/src/assets/images/char_civilian_commuter_1797246684041.jpg';
import hostileThugImg from '/src/assets/images/char_hostile_thug_1797246685365.jpg';
import zombieInfectedImg from '/src/assets/images/char_zombie_infected_1797246686196.jpg';
import titleKeyArtImg from '/src/assets/images/title_keyart_train_1797247673282.jpg';
import gameOverKeyArtImg from '/src/assets/images/gameover_keyart_breach_1797247673188.jpg';
import victoryKeyArtImg from '/src/assets/images/victory_keyart_sanctuary_1797247673045.jpg';

const ASSETS = {
  platformMidnight: platformMidnightImg,
  platformSanctuary: platformSanctuaryImg,
  trainInteriorFrame: trainInteriorFrameImg,
  trainDoorPanel: trainDoorPanelImg,
  civilianOffice: civilianOfficeImg,
  civilianCommuter: civilianCommuterImg,
  hostileThug: hostileThugImg,
  zombieInfected: zombieInfectedImg,
  titleKeyArt: titleKeyArtImg,
  gameOverKeyArt: gameOverKeyArtImg,
  victoryKeyArt: victoryKeyArtImg,
} as const;

interface FrameCutout {
  url: string;
  holeMinX: number;
  holeMinY: number;
  holeMaxX: number;
  holeMaxY: number;
}

type CutoutMap = {
  civilianOffice: string | null;
  civilianCommuter: string | null;
  hostileThug: string | null;
  zombieInfected: string | null;
  doorPanel: string | null;
  interiorFrame: FrameCutout | null;
};

function processStudioCutout(src: string): Promise<string | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const maxH = 520;
        const scale = Math.min(1, maxH / Math.max(1, img.naturalHeight));
        const w = Math.max(1, Math.round(img.naturalWidth * scale));
        const h = Math.max(1, Math.round(img.naturalHeight * scale));

        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) {
          resolve(null);
          return;
        }
        ctx.drawImage(img, 0, 0, w, h);
        const imageData = ctx.getImageData(0, 0, w, h);
        const d = imageData.data;
        const total = w * h;
        const isBg = new Uint8Array(total);
        const queue = new Int32Array(total);
        let qHead = 0;
        let qTail = 0;

        const isStudioBgPixel = (idx: number): boolean => {
          const p = idx * 4;
          const r = d[p];
          const g = d[p + 1];
          const b = d[p + 2];
          const lum = 0.299 * r + 0.587 * g + 0.114 * b;
          const sat = Math.max(r, g, b) - Math.min(r, g, b);
          return lum >= 196 && sat <= 28;
        };

        const enqueue = (idx: number) => {
          if (isBg[idx] === 0 && isStudioBgPixel(idx)) {
            isBg[idx] = 1;
            queue[qTail++] = idx;
          }
        };

        for (let x = 0; x < w; x++) {
          enqueue(x);
          enqueue((h - 1) * w + x);
        }
        for (let y = 0; y < h; y++) {
          enqueue(y * w);
          enqueue(y * w + (w - 1));
        }

        while (qHead < qTail) {
          const cur = queue[qHead++];
          const cx = cur % w;
          const cy = (cur - cx) / w;
          if (cx > 0) enqueue(cur - 1);
          if (cx < w - 1) enqueue(cur + 1);
          if (cy > 0) enqueue(cur - w);
          if (cy < h - 1) enqueue(cur + w);
        }

        // Apply transparency and soft edge anti-halo feathering
        let minX = w;
        let minY = h;
        let maxX = 0;
        let maxY = 0;

        for (let y = 0; y < h; y++) {
          for (let x = 0; x < w; x++) {
            const idx = y * w + x;
            const p = idx * 4;
            if (isBg[idx] === 1) {
              d[p + 3] = 0;
              continue;
            }

            // Check 4-neighbors for background adjacency to de-halo bright rim
            const touchesBg =
              (x > 0 && isBg[idx - 1] === 1) ||
              (x < w - 1 && isBg[idx + 1] === 1) ||
              (y > 0 && isBg[idx - w] === 1) ||
              (y < h - 1 && isBg[idx + w] === 1);

            if (touchesBg) {
              const r = d[p];
              const g = d[p + 1];
              const b = d[p + 2];
              const lum = 0.299 * r + 0.587 * g + 0.114 * b;
              const sat = Math.max(r, g, b) - Math.min(r, g, b);
              if (lum > 150 && sat < 34) {
                const fade = Math.max(0.12, Math.min(1, (220 - lum) / 70));
                d[p + 3] = Math.round(255 * fade);
                d[p] = Math.round(r * 0.72);
                d[p + 1] = Math.round(g * 0.72);
                d[p + 2] = Math.round(b * 0.72);
              }
            }

            if (d[p + 3] > 20) {
              if (x < minX) minX = x;
              if (y < minY) minY = y;
              if (x > maxX) maxX = x;
              if (y > maxY) maxY = y;
            }
          }
        }

        ctx.putImageData(imageData, 0, 0);

        if (maxX <= minX || maxY <= minY) {
          resolve(null);
          return;
        }

        const cropW = maxX - minX + 1;
        const cropH = maxY - minY + 1;
        const outCanvas = document.createElement('canvas');
        outCanvas.width = cropW;
        outCanvas.height = cropH;
        const outCtx = outCanvas.getContext('2d');
        if (!outCtx) {
          resolve(null);
          return;
        }
        outCtx.drawImage(canvas, minX, minY, cropW, cropH, 0, 0, cropW, cropH);
        resolve(outCanvas.toDataURL('image/png'));
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

function processTrainFrameCutout(src: string): Promise<FrameCutout | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const w = Math.min(1280, img.naturalWidth);
        const h = Math.max(1, Math.round((img.naturalHeight / img.naturalWidth) * w));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) {
          resolve(null);
          return;
        }
        ctx.drawImage(img, 0, 0, w, h);
        const imageData = ctx.getImageData(0, 0, w, h);
        const d = imageData.data;
        const total = w * h;
        const isHole = new Uint8Array(total);
        const queue = new Int32Array(total);
        let qHead = 0;
        let qTail = 0;

        const isWhiteOpening = (idx: number): boolean => {
          const p = idx * 4;
          const r = d[p];
          const g = d[p + 1];
          const b = d[p + 2];
          const lum = 0.299 * r + 0.587 * g + 0.114 * b;
          const sat = Math.max(r, g, b) - Math.min(r, g, b);
          return lum >= 220 && sat <= 20;
        };

        const enqueue = (idx: number) => {
          if (isHole[idx] === 0 && isWhiteOpening(idx)) {
            isHole[idx] = 1;
            queue[qTail++] = idx;
          }
        };

        // Flood-fill ONLY from exact center of the doorway opening
        enqueue(Math.floor(h * 0.5) * w + Math.floor(w * 0.5));

        while (qHead < qTail) {
          const cur = queue[qHead++];
          const cx = cur % w;
          const cy = (cur - cx) / w;
          if (cx > 0) enqueue(cur - 1);
          if (cx < w - 1) enqueue(cur + 1);
          if (cy > 0) enqueue(cur - w);
          if (cy < h - 1) enqueue(cur + w);
        }

        let minX = w;
        let minY = h;
        let maxX = 0;
        let maxY = 0;

        for (let y = 0; y < h; y++) {
          for (let x = 0; x < w; x++) {
            const idx = y * w + x;
            const p = idx * 4;
            if (isHole[idx] === 1) {
              d[p + 3] = 0;
              if (x < minX) minX = x;
              if (y < minY) minY = y;
              if (x > maxX) maxX = x;
              if (y > maxY) maxY = y;
            } else {
              const touchesHole =
                (x > 0 && isHole[idx - 1] === 1) ||
                (x < w - 1 && isHole[idx + 1] === 1) ||
                (y > 0 && isHole[idx - w] === 1) ||
                (y < h - 1 && isHole[idx + w] === 1);
              if (touchesHole) {
                const lum = 0.299 * d[p] + 0.587 * d[p + 1] + 0.114 * d[p + 2];
                if (lum > 165) {
                  d[p + 3] = Math.round(255 * Math.max(0.15, (230 - lum) / 65));
                  d[p] = Math.round(d[p] * 0.5);
                  d[p + 1] = Math.round(d[p + 1] * 0.5);
                  d[p + 2] = Math.round(d[p + 2] * 0.5);
                }
              }
            }
          }
        }

        if (maxX <= minX || maxY <= minY) {
          resolve(null);
          return;
        }

        ctx.putImageData(imageData, 0, 0);
        resolve({
          url: canvas.toDataURL('image/png'),
          holeMinX: minX / w,
          holeMinY: minY / h,
          holeMaxX: maxX / w,
          holeMaxY: maxY / h,
        });
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

function processDoorPanelCutout(src: string): Promise<string | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const iw = img.naturalWidth;
        const ih = img.naturalHeight;
        // Crop cleanly to the stainless steel sliding door leaf
        const sx = Math.round(iw * 0.278);
        const sy = Math.round(ih * 0.08);
        const sw = Math.round(iw * 0.534);
        const sh = Math.round(ih * 0.92);

        const cw = 360;
        const ch = Math.max(1, Math.round((sh / sw) * cw));

        const canvas = document.createElement('canvas');
        canvas.width = cw;
        canvas.height = ch;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) {
          resolve(null);
          return;
        }
        ctx.drawImage(img, sx, sy, sw, sh, 0, 0, cw, ch);
        const imageData = ctx.getImageData(0, 0, cw, ch);
        const d = imageData.data;
        const total = cw * ch;
        const isGlass = new Uint8Array(total);
        const queue = new Int32Array(total);
        let qHead = 0;
        let qTail = 0;

        const isWhiteWindow = (idx: number): boolean => {
          const p = idx * 4;
          const r = d[p];
          const g = d[p + 1];
          const b = d[p + 2];
          const lum = 0.299 * r + 0.587 * g + 0.114 * b;
          const sat = Math.max(r, g, b) - Math.min(r, g, b);
          return lum >= 216 && sat <= 22;
        };

        const enqueue = (idx: number) => {
          if (isGlass[idx] === 0 && isWhiteWindow(idx)) {
            isGlass[idx] = 1;
            queue[qTail++] = idx;
          }
        };

        // Flood-fill ONLY inside the upper rectangular door window pane
        enqueue(Math.round(ch * 0.3) * cw + Math.round(cw * 0.44));

        while (qHead < qTail) {
          const cur = queue[qHead++];
          const cx = cur % cw;
          const cy = (cur - cx) / cw;
          if (cx > 0) enqueue(cur - 1);
          if (cx < cw - 1) enqueue(cur + 1);
          if (cy > 0) enqueue(cur - cw);
          if (cy < ch - 1) enqueue(cur + cw);
        }

        for (let i = 0; i < total; i++) {
          if (isGlass[i] === 1) {
            const p = i * 4;
            d[p] = 18;
            d[p + 1] = 28;
            d[p + 2] = 42;
            d[p + 3] = 74; // Semi-transparent tinted train window glass
          }
        }

        ctx.putImageData(imageData, 0, 0);
        resolve(canvas.toDataURL('image/png'));
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

const STATIONS: StationConfig[] = [
  {
    index: 1,
    name: '浅草橋地下',
    nextName: '神田川貨物',
    timeLimit: 9.0,
    ambient: 'normal',
    warningNote: '第一避難列車 — 乗客を確認し、感染者を乗せるな',
    spawns: [
      { id: 's1-1', kind: 'civilian', spawnAt: 0.3, speed: 0.34, lane: -0.25, quote: '乗ります！待って！', variant: 0 },
      { id: 's1-2', kind: 'civilian', spawnAt: 1.8, speed: 0.33, lane: 0.28, quote: '助かった…終電だ！', variant: 1 },
      { id: 's1-3', kind: 'infected', spawnAt: 4.3, speed: 0.27, lane: 0.02, quote: '……アァァ……', variant: 0 },
    ],
  },
  {
    index: 2,
    name: '神田川貨物',
    nextName: '霧ヶ丘',
    timeLimit: 9.5,
    ambient: 'mist',
    warningNote: '濃霧警報 — 悪質乗客の強引な乗車に注意',
    spawns: [
      { id: 's2-1', kind: 'civilian', spawnAt: 0.3, speed: 0.35, lane: 0.3, quote: 'お願いします、乗せて！', variant: 2 },
      { id: 's2-2', kind: 'civilian', spawnAt: 1.5, speed: 0.34, lane: -0.35, quote: '家族が待ってるんだ！', variant: 0 },
      { id: 's2-3', kind: 'hostile', spawnAt: 3.6, speed: 0.36, lane: 0.05, quote: 'どけ！俺が先だ！', variant: 0 },
      { id: 's2-4', kind: 'infected', spawnAt: 5.7, speed: 0.31, lane: -0.18, quote: 'カ、噛マレタ…', variant: 1 },
    ],
  },
  {
    index: 3,
    name: '霧ヶ丘',
    nextName: '灰原総合病院前',
    timeLimit: 10.0,
    ambient: 'mist',
    warningNote: '感染者接近中 — 後ろの乗客を見捨てる決断も必要',
    spawns: [
      { id: 's3-1', kind: 'civilian', spawnAt: 0.3, speed: 0.37, lane: -0.28, quote: 'はやく、閉めてくれ…！', variant: 1 },
      { id: 's3-2', kind: 'infected', spawnAt: 2.3, speed: 0.34, lane: 0.14, quote: 'ニガサナイ……', variant: 2 },
      { id: 's3-3', kind: 'civilian', spawnAt: 4.4, speed: 0.35, lane: -0.1, quote: '置いていかないで！', variant: 2 },
      { id: 's3-4', kind: 'civilian', spawnAt: 5.6, speed: 0.34, lane: 0.36, quote: 'まだ走れる、待って！', variant: 0 },
      { id: 's3-5', kind: 'infected', spawnAt: 7.0, speed: 0.36, lane: 0.0, quote: '……グォォォ…', variant: 0 },
    ],
  },
  {
    index: 4,
    name: '灰原総合病院前',
    nextName: '鉄橋高架',
    timeLimit: 10.5,
    ambient: 'hospital',
    warningNote: '医療隔離エリア — 初期感染者はライト下で豹変する',
    spawns: [
      { id: 's4-1', kind: 'civilian', spawnAt: 0.3, speed: 0.35, lane: 0.25, quote: '医師だ！噛まれていない！', variant: 2 },
      {
        id: 's4-2',
        kind: 'infected',
        spawnAt: 2.0,
        speed: 0.33,
        lane: -0.18,
        quote: 'ダイジョウブ…ア、アツイ…',
        mimicRevealAt: 0.44,
        variant: 1,
      },
      { id: 's4-3', kind: 'civilian', spawnAt: 4.2, speed: 0.36, lane: 0.32, quote: '病院が落ちたんだ！', variant: 0 },
      { id: 's4-4', kind: 'infected', spawnAt: 5.9, speed: 0.35, lane: -0.05, quote: 'チガウ…タベタイ…', variant: 2 },
    ],
  },
  {
    index: 5,
    name: '鉄橋高架',
    nextName: '旧都庁連絡口',
    timeLimit: 10.5,
    ambient: 'storm',
    warningNote: '暴風雨 — 乱入者と疾走型の感染者が混在',
    spawns: [
      { id: 's5-1', kind: 'civilian', spawnAt: 0.25, speed: 0.38, lane: -0.32, quote: '乗せてください！', variant: 1 },
      { id: 's5-2', kind: 'civilian', spawnAt: 1.2, speed: 0.38, lane: 0.2, quote: '急いで発車しろ！', variant: 0 },
      { id: 's5-3', kind: 'hostile', spawnAt: 2.8, speed: 0.4, lane: -0.06, quote: 'ドア押さえろ！乗せろ！', variant: 1 },
      { id: 's5-4', kind: 'civilian', spawnAt: 4.7, speed: 0.36, lane: 0.35, quote: '突き飛ばされた…助けて！', variant: 2 },
      { id: 's5-5', kind: 'infected', spawnAt: 6.1, speed: 0.41, lane: 0.08, quote: 'アァァァァッ！！', variant: 0 },
    ],
  },
  {
    index: 6,
    name: '旧都庁連絡口',
    nextName: '地下車両基地',
    timeLimit: 11.0,
    ambient: 'mist',
    warningNote: '大規模パニック — 群衆の隙を突く感染者に警戒せよ',
    spawns: [
      { id: 's6-1', kind: 'civilian', spawnAt: 0.2, speed: 0.39, lane: 0.28, quote: 'まだ空きはあるか！？', variant: 0 },
      { id: 's6-2', kind: 'civilian', spawnAt: 1.0, speed: 0.39, lane: -0.3, quote: '後ろから来てる！', variant: 2 },
      { id: 's6-3', kind: 'hostile', spawnAt: 2.3, speed: 0.41, lane: 0.05, quote: '邪魔だ！どきやがれ！', variant: 0 },
      {
        id: 's6-4',
        kind: 'infected',
        spawnAt: 3.7,
        speed: 0.38,
        lane: -0.2,
        quote: '…タス…ケ…ｸﾞｫ',
        mimicRevealAt: 0.46,
        variant: 2,
      },
      { id: 's6-5', kind: 'civilian', spawnAt: 5.3, speed: 0.37, lane: 0.34, quote: 'あと一人だけ…！', variant: 1 },
      { id: 's6-6', kind: 'infected', spawnAt: 6.6, speed: 0.43, lane: -0.02, quote: 'オマエモ…コッチへ…', variant: 1 },
    ],
  },
  {
    index: 7,
    name: '地下車両基地',
    nextName: '終着・桜ヶ丘避難区',
    timeLimit: 11.5,
    ambient: 'blackout',
    warningNote: '停電発生 — 車内灯の届く近距離で正体を見抜け',
    spawns: [
      { id: 's7-1', kind: 'civilian', spawnAt: 0.3, speed: 0.38, lane: -0.26, quote: '暗い…扉どこだ！？', variant: 1 },
      { id: 's7-2', kind: 'civilian', spawnAt: 1.2, speed: 0.39, lane: 0.26, quote: 'これが最後の電車か！', variant: 0 },
      {
        id: 's7-3',
        kind: 'infected',
        spawnAt: 2.7,
        speed: 0.38,
        lane: 0.02,
        quote: 'ミ…ツ…ケ…タ……',
        mimicRevealAt: 0.48,
        variant: 0,
      },
      { id: 's7-4', kind: 'hostile', spawnAt: 4.3, speed: 0.42, lane: -0.32, quote: '開けろ！こじ開けるぞ！', variant: 1 },
      { id: 's7-5', kind: 'civilian', spawnAt: 5.8, speed: 0.4, lane: 0.3, quote: '避難区まであと一駅…！', variant: 2 },
      { id: 's7-6', kind: 'infected', spawnAt: 7.1, speed: 0.44, lane: 0.05, quote: 'イクナァァァッ！', variant: 2 },
    ],
  },
  {
    index: 8,
    name: '桜ヶ丘避難区',
    nextName: '終点（保護完了）',
    timeLimit: 0,
    ambient: 'sanctuary',
    warningNote: '終着駅 到着 — 生存者保護ゲート開放',
    spawns: [],
    isTerminal: true,
  },
];

function computeRank(stats: GameStats): { rank: 'S' | 'A' | 'B' | 'C'; title: string; comment: string } {
  const score =
    stats.rescued * 12 +
    stats.closeCalls * 8 +
    Math.round(stats.cabinOrder * 0.4) -
    stats.missed * 3 -
    stats.hostilesBoarded * 15;

  if (stats.rescued >= 11 && stats.hostilesBoarded === 0 && stats.cabinOrder >= 90) {
    return {
      rank: 'S',
      title: '伝説の終電マスター',
      comment: '完璧な見極めで多数の市民を救出し、車内の秩序も完全に守り抜いた。',
    };
  }
  if (score >= 120 && stats.rescued >= 8) {
    return {
      rank: 'A',
      title: '冷静沈着な車掌',
      comment: '極限の暗闇の中でも判断を誤らず、終電の使命を立派に果たした。',
    };
  }
  if (score >= 75 && stats.rescued >= 6) {
    return {
      rank: 'B',
      title: '生還の運行主任',
      comment: '苦渋の決断を下しつつも、車両と生存者を避難区まで導いた。',
    };
  }
  return {
    rank: 'C',
    title: '薄氷の生存者',
    comment: '辛うじて終着駅へ辿り着いたが、ホームにはまだ助けを待つ声が残っていた。',
  };
}

export default function App() {
  const [screen, setScreen] = useState<GameScreen>('TITLE');
  const [phase, setPhase] = useState<StationPhase>('ARRIVING');
  const [stationIdx, setStationIdx] = useState<number>(0); // 0..7
  const [timeLeft, setTimeLeft] = useState<number>(STATIONS[0].timeLimit);
  const [doorOpenAmount, setDoorOpenAmount] = useState<number>(0); // 0 = closed, 1 = open
  const [entities, setEntities] = useState<ActiveEntity[]>([]);
  const [stats, setStats] = useState<GameStats>({
    rescued: 0,
    missed: 0,
    closeCalls: 0,
    hostilesBoarded: 0,
    cabinOrder: 100,
    reachedStation: 1,
    gameOverReason: '',
  });
  const [banner, setBanner] = useState<EventBanner | null>(null);
  const [muted, setMuted] = useState<boolean>(false);
  const [shakeMode, setShakeMode] = useState<'none' | 'slam' | 'horror'>('none');
  const [flashTone, setFlashTone] = useState<'none' | 'white' | 'red' | 'emerald'>('none');
  const [flickerLevel, setFlickerLevel] = useState<number>(1);
  const [copied, setCopied] = useState<boolean>(false);
  const [cutouts, setCutouts] = useState<CutoutMap>({
    civilianOffice: null,
    civilianCommuter: null,
    hostileThug: null,
    zombieInfected: null,
    doorPanel: null,
    interiorFrame: null,
  });
  const [bgFailed, setBgFailed] = useState<{
    midnight: boolean;
    sanctuary: boolean;
    titleKeyArt: boolean;
    gameOverKeyArt: boolean;
    victoryKeyArt: boolean;
  }>({
    midnight: false,
    sanctuary: false,
    titleKeyArt: false,
    gameOverKeyArt: false,
    victoryKeyArt: false,
  });

  // Refs for real-time 60fps loop and leak-free cleanup
  const audioCtxRef = useRef<AudioContext | null>(null);
  const mutedRef = useRef<boolean>(false);
  const phaseRef = useRef<StationPhase>('ARRIVING');
  const stationIdxRef = useRef<number>(0);
  const elapsedInPhaseRef = useRef<number>(0);
  const doorOpenRef = useRef<number>(0);
  const entitiesRef = useRef<ActiveEntity[]>([]);
  const statsRef = useRef<GameStats>(stats);
  const spawnedIdsRef = useRef<Set<string>>(new Set());
  const actionLockRef = useRef<boolean>(false);
  const urgentBellTriggeredRef = useRef<boolean>(false);
  const timeoutsRef = useRef<number[]>([]);
  const rafRef = useRef<number | null>(null);
  const bannerIdRef = useRef<number>(1);
  const gameActiveRef = useRef<boolean>(false);

  mutedRef.current = muted;

  const currentStation = STATIONS[stationIdx] ?? STATIONS[0];

  const registerTimeout = useCallback((fn: () => void, ms: number) => {
    const id = window.setTimeout(() => {
      timeoutsRef.current = timeoutsRef.current.filter((t) => t !== id);
      fn();
    }, ms);
    timeoutsRef.current.push(id);
    return id;
  }, []);

  const clearAllTimers = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    timeoutsRef.current.forEach((id) => clearTimeout(id));
    timeoutsRef.current = [];
  }, []);

  // --- Web Audio API Synthesizer ---
  const ensureAudio = useCallback((): AudioContext | null => {
    if (mutedRef.current) return null;
    try {
      if (!audioCtxRef.current) {
        const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        if (!AudioCtx) return null;
        audioCtxRef.current = new AudioCtx();
      }
      if (audioCtxRef.current.state === 'suspended') {
        void audioCtxRef.current.resume();
      }
      return audioCtxRef.current;
    } catch {
      return null;
    }
  }, []);

  const playTone = useCallback(
    (
      freq: number,
      duration: number,
      type: OscillatorType = 'sine',
      gainPeak = 0.14,
      delay = 0,
      endFreq?: number
    ) => {
      const ctx = ensureAudio();
      if (!ctx) return;
      try {
        const now = ctx.currentTime + delay;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = type;
        osc.frequency.setValueAtTime(freq, now);
        if (endFreq !== undefined) {
          osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), now + duration);
        }
        gain.gain.setValueAtTime(0.0001, now);
        gain.gain.linearRampToValueAtTime(gainPeak, now + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now);
        osc.stop(now + duration + 0.02);
      } catch {
        // Ignore audio scheduling errors in restricted sandboxes
      }
    },
    [ensureAudio]
  );

  const playNoiseBurst = useCallback(
    (duration: number, filterFreq: number, gainPeak = 0.15) => {
      const ctx = ensureAudio();
      if (!ctx) return;
      try {
        const bufferSize = Math.floor(ctx.sampleRate * duration);
        const buffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
        const data = buffer.getChannelData(0);
        for (let i = 0; i < bufferSize; i++) {
          data[i] = Math.random() * 2 - 1;
        }
        const source = ctx.createBufferSource();
        source.buffer = buffer;

        const filter = ctx.createBiquadFilter();
        filter.type = 'bandpass';
        filter.frequency.setValueAtTime(filterFreq, ctx.currentTime);
        filter.Q.setValueAtTime(1.4, ctx.currentTime);

        const gain = ctx.createGain();
        gain.gain.setValueAtTime(gainPeak, ctx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + duration);

        source.connect(filter);
        filter.connect(gain);
        gain.connect(ctx.destination);
        source.start();
        source.stop(ctx.currentTime + duration + 0.02);
      } catch {
        // Ignore
      }
    },
    [ensureAudio]
  );

  const playStationChime = useCallback(() => {
    playTone(783.99, 0.22, 'triangle', 0.1, 0);
    playTone(987.77, 0.26, 'triangle', 0.1, 0.14);
    playTone(1174.66, 0.35, 'sine', 0.1, 0.28);
  }, [playTone]);

  const playUrgentBell = useCallback(() => {
    for (let i = 0; i < 4; i++) {
      playTone(1046.5, 0.09, 'square', 0.045, i * 0.14);
      playTone(1318.5, 0.09, 'sine', 0.06, i * 0.14 + 0.05);
    }
  }, [playTone]);

  const playDoorSlam = useCallback(() => {
    playNoiseBurst(0.22, 1100, 0.14);
    playTone(125, 0.24, 'triangle', 0.24, 0.1, 34);
    playTone(75, 0.28, 'sine', 0.26, 0.11, 28);
  }, [playNoiseBurst, playTone]);

  const playBoardCivilian = useCallback(() => {
    playTone(587.33, 0.12, 'sine', 0.09, 0);
    playTone(880, 0.18, 'sine', 0.09, 0.08);
  }, [playTone]);

  const playBoardHostile = useCallback(() => {
    playTone(145, 0.28, 'sawtooth', 0.15, 0, 82);
    playTone(98, 0.32, 'square', 0.13, 0.04, 65);
  }, [playTone]);

  const playCloseCall = useCallback(() => {
    playTone(1244.5, 0.14, 'triangle', 0.14, 0);
    playTone(1661.2, 0.22, 'sine', 0.13, 0.07);
  }, [playTone]);

  const playGameOverSound = useCallback(() => {
    playTone(311.13, 0.65, 'sawtooth', 0.14, 0, 110);
    playTone(220.0, 0.75, 'sawtooth', 0.14, 0.02, 73);
    playTone(82.41, 0.9, 'triangle', 0.22, 0, 32);
    playNoiseBurst(0.35, 500, 0.15);
  }, [playNoiseBurst, playTone]);

  const playVictorySound = useCallback(() => {
    const notes = [523.25, 659.25, 783.99, 987.77, 1046.5];
    notes.forEach((n, idx) => {
      playTone(n, 0.45, 'triangle', 0.11, idx * 0.11);
    });
  }, [playTone]);

  const triggerBanner = useCallback(
    (text: string, tone: EventBanner['tone']) => {
      const id = bannerIdRef.current++;
      setBanner({ id, text, tone });
      registerTimeout(() => {
        setBanner((prev) => (prev && prev.id === id ? null : prev));
      }, 1750);
    },
    [registerTimeout]
  );

  const triggerShake = useCallback(
    (mode: 'slam' | 'horror', duration = 340) => {
      setShakeMode(mode);
      registerTimeout(() => setShakeMode('none'), duration);
    },
    [registerTimeout]
  );

  const triggerFlash = useCallback(
    (tone: 'white' | 'red' | 'emerald', duration = 260) => {
      setFlashTone(tone);
      registerTimeout(() => setFlashTone('none'), duration);
    },
    [registerTimeout]
  );

  const triggerGameOver = useCallback(
    (reason: string) => {
      if (phaseRef.current === 'TERMINAL_ARRIVAL') return;
      gameActiveRef.current = false;
      clearAllTimers();
      actionLockRef.current = true;
      playGameOverSound();
      setShakeMode('horror');
      setFlashTone('red');
      setStats({
        ...statsRef.current,
        reachedStation: STATIONS[stationIdxRef.current]?.index ?? 1,
        gameOverReason: reason,
      });
      setScreen('GAME_OVER');
    },
    [clearAllTimers, playGameOverSound]
  );

  const setupStation = useCallback(
    (idx: number) => {
      const cfg = STATIONS[idx];
      stationIdxRef.current = idx;
      setStationIdx(idx);
      spawnedIdsRef.current = new Set();
      entitiesRef.current = [];
      setEntities([]);
      elapsedInPhaseRef.current = 0;
      urgentBellTriggeredRef.current = false;
      actionLockRef.current = false;

      if (cfg.isTerminal) {
        phaseRef.current = 'TERMINAL_ARRIVAL';
        setPhase('TERMINAL_ARRIVAL');
        doorOpenRef.current = 0;
        setDoorOpenAmount(0);
        playVictorySound();
        triggerFlash('emerald', 600);
        registerTimeout(() => {
          gameActiveRef.current = false;
          setStats({ ...statsRef.current, reachedStation: TOTAL_STATIONS });
          setScreen('VICTORY');
        }, 1850);
      } else {
        phaseRef.current = 'ARRIVING';
        setPhase('ARRIVING');
        doorOpenRef.current = 0;
        setDoorOpenAmount(0);
        setTimeLeft(cfg.timeLimit);
        setStats((prev) => {
          const next = { ...prev, reachedStation: cfg.index };
          statsRef.current = next;
          return next;
        });
        playStationChime();
      }
    },
    [playStationChime, playVictorySound, registerTimeout, triggerFlash]
  );

  const startGame = useCallback(() => {
    clearAllTimers();
    ensureAudio();
    gameActiveRef.current = true;
    const initialStats: GameStats = {
      rescued: 0,
      missed: 0,
      closeCalls: 0,
      hostilesBoarded: 0,
      cabinOrder: 100,
      reachedStation: 1,
      gameOverReason: '',
    };
    statsRef.current = initialStats;
    setStats(initialStats);
    setBanner(null);
    setShakeMode('none');
    setFlashTone('none');
    setCopied(false);
    setScreen('PLAYING');
    setupStation(0);
  }, [clearAllTimers, ensureAudio, setupStation]);

  // --- Core 1-Button Action: Close Door & Depart ---
  const handleCloseDoor = useCallback(
    (autoForced = false) => {
      if (screen !== 'PLAYING' || phaseRef.current !== 'BOARDING' || actionLockRef.current) return;
      actionLockRef.current = true;
      ensureAudio();

      const cfg = STATIONS[stationIdxRef.current];
      const currentEntities = entitiesRef.current;

      // Check if an infected entity is right at the doorway when auto-timeout happened
      if (autoForced) {
        const lungingInfected = currentEntities.find(
          (e) => e.status === 'approaching' && e.kind === 'infected' && e.progress >= 0.72
        );
        if (lungingInfected) {
          triggerGameOver('発車遅れにより、感染者が閉まりかけたドアをこじ開けました。');
          return;
        }
      }

      playDoorSlam();
      triggerShake('slam', 300);
      triggerFlash('white', 170);

      let closeCallCount = 0;
      let missedHere = 0;

      // Mark approaching entities as blocked
      const updated = currentEntities.map((e) => {
        if (e.status === 'approaching') {
          if (e.progress >= 0.74 && (e.kind === 'infected' || e.kind === 'hostile')) {
            closeCallCount += 1;
          }
          if (e.kind === 'civilian') {
            missedHere += 1;
          }
          return { ...e, status: 'blocked' as const };
        }
        return e;
      });

      // Also count any civilian in this station's script who hadn't even spawned yet
      const unspawnedCivilians = cfg.spawns.filter(
        (s) => s.kind === 'civilian' && !spawnedIdsRef.current.has(s.id)
      ).length;
      missedHere += unspawnedCivilians;

      entitiesRef.current = updated;
      setEntities(updated);

      let nextOrder = statsRef.current.cabinOrder;
      if (autoForced) {
        nextOrder = Math.max(0, nextOrder - 15);
      }

      const nextStats: GameStats = {
        ...statsRef.current,
        missed: statsRef.current.missed + missedHere,
        closeCalls: statsRef.current.closeCalls + closeCallCount,
        cabinOrder: nextOrder,
      };
      statsRef.current = nextStats;
      setStats(nextStats);

      if (autoForced && nextOrder <= 0) {
        triggerGameOver('発車遅れによる車内パニックで秩序が完全に崩壊しました。');
        return;
      }

      if (closeCallCount > 0) {
        playCloseCall();
        triggerBanner(`危機一髪！危険人物をドア前で遮断`, 'closecall');
      } else if (autoForced) {
        triggerBanner('時間切れにより強制発車（車内動揺 -15%）', 'warn');
      } else if (missedHere > 0) {
        triggerBanner(`閉扉完了（ホームに${missedHere}名を残して発車）`, 'safe');
      } else {
        triggerBanner('閉扉完了・発車します', 'safe');
      }

      phaseRef.current = 'CLOSING';
      setPhase('CLOSING');
      elapsedInPhaseRef.current = 0;
    },
    [
      ensureAudio,
      playCloseCall,
      playDoorSlam,
      screen,
      triggerBanner,
      triggerFlash,
      triggerGameOver,
      triggerShake,
    ]
  );

  // Keyboard support (Space / Enter)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat) return;
      if (e.code === 'Space' || e.code === 'Enter') {
        if (screen === 'PLAYING' && phaseRef.current === 'BOARDING') {
          e.preventDefault();
          handleCloseDoor(false);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleCloseDoor, screen]);

  // --- Main Animation & Simulation Loop ---
  useEffect(() => {
    if (screen !== 'PLAYING') return;

    let lastTs = performance.now();

    const tick = (now: number) => {
      const dt = Math.min(0.05, Math.max(0.001, (now - lastTs) / 1000));
      lastTs = now;

      const curPhase = phaseRef.current;
      const cfg = STATIONS[stationIdxRef.current];
      elapsedInPhaseRef.current += dt;
      const t = elapsedInPhaseRef.current;

      // Atmospheric light flicker calculation
      if (cfg.ambient === 'blackout') {
        setFlickerLevel(Math.sin(now * 0.017) > 0.72 ? 0.45 : 0.18);
      } else if (cfg.ambient === 'storm' || cfg.ambient === 'hospital') {
        const pulse = Math.sin(now * 0.023) * Math.cos(now * 0.041);
        setFlickerLevel(pulse > 0.68 ? 0.55 : 0.96);
      } else {
        setFlickerLevel(Math.sin(now * 0.031) > 0.92 ? 0.65 : 1);
      }

      if (curPhase === 'ARRIVING') {
        const dur = 0.85;
        const p = Math.min(1, t / dur);
        // Smooth door opening during final 0.5s of arrival
        const openEase = p < 0.3 ? 0 : 1 - Math.pow(1 - (p - 0.3) / 0.7, 3);
        doorOpenRef.current = openEase;
        setDoorOpenAmount(openEase);

        if (p >= 1) {
          phaseRef.current = 'BOARDING';
          setPhase('BOARDING');
          elapsedInPhaseRef.current = 0;
          doorOpenRef.current = 1;
          setDoorOpenAmount(1);
        }
      } else if (curPhase === 'BOARDING') {
        const remaining = Math.max(0, cfg.timeLimit - t);
        setTimeLeft(remaining);

        if (remaining <= 3.0 && !urgentBellTriggeredRef.current) {
          urgentBellTriggeredRef.current = true;
          playUrgentBell();
        }

        // Spawn scheduled entities
        const nextEntities: ActiveEntity[] = entitiesRef.current.map((e) => ({ ...e }));
        for (const sp of cfg.spawns) {
          if (!spawnedIdsRef.current.has(sp.id) && t >= sp.spawnAt) {
            spawnedIdsRef.current.add(sp.id);
            nextEntities.push({
              ...sp,
              progress: 0,
              status: 'approaching',
              gaitPhase: Math.random() * Math.PI * 2,
            });
          }
        }

        // Advance approaching entities
        let fatalInfected = false;
        let hostilesNow = 0;
        let civiliansNow = 0;
        let overCapacityHit = false;

        for (let i = 0; i < nextEntities.length; i++) {
          const ent = nextEntities[i];
          if (ent.status !== 'approaching') continue;

          // Infected lurches unevenly; civilians jog steadily; hostiles surge
          const speedMod =
            ent.kind === 'infected'
              ? 0.8 + 0.42 * Math.abs(Math.sin(ent.gaitPhase * 1.4))
              : ent.kind === 'hostile'
                ? 1.05
                : 1.0;

          ent.progress += ent.speed * speedMod * dt;
          ent.gaitPhase += dt * (ent.kind === 'infected' ? 9 : 11);

          if (ent.progress >= 1.0) {
            ent.progress = 1.0;
            ent.status = 'boarded';

            if (ent.kind === 'infected') {
              fatalInfected = true;
            } else if (ent.kind === 'hostile') {
              hostilesNow += 1;
            } else {
              civiliansNow += 1;
            }
          }
        }

        entitiesRef.current = nextEntities;
        setEntities(nextEntities);

        if (fatalInfected) {
          triggerGameOver('感染者が車内に侵入しました。車内は一瞬でパニックに陥った……');
          return;
        }

        if (civiliansNow > 0) {
          const currentRescued = statsRef.current.rescued;
          const newRescued = currentRescued + civiliansNow;
          let orderDelta = 0;
          if (newRescued > MAX_CAPACITY) {
            overCapacityHit = true;
            orderDelta = -12 * civiliansNow;
          }
          const updatedStats: GameStats = {
            ...statsRef.current,
            rescued: Math.min(MAX_CAPACITY, newRescued),
            cabinOrder: Math.max(0, statsRef.current.cabinOrder + orderDelta),
          };
          statsRef.current = updatedStats;
          setStats(updatedStats);
          playBoardCivilian();
          if (overCapacityHit) {
            triggerBanner('定員超過！車内が過密状態です（治安悪化）', 'warn');
          } else {
            triggerBanner(`一般乗客が乗車（+${civiliansNow}名）`, 'safe');
          }
          if (updatedStats.cabinOrder <= 0) {
            triggerGameOver('過剰な混雑により車内で将棋倒しと暴動が発生しました。');
            return;
          }
        }

        if (hostilesNow > 0) {
          const updatedStats: GameStats = {
            ...statsRef.current,
            hostilesBoarded: statsRef.current.hostilesBoarded + hostilesNow,
            cabinOrder: Math.max(0, statsRef.current.cabinOrder - 35 * hostilesNow),
          };
          statsRef.current = updatedStats;
          setStats(updatedStats);
          playBoardHostile();
          triggerShake('horror', 380);
          triggerFlash('red', 240);
          triggerBanner(`悪質人間が乱入！車内治安 -${35 * hostilesNow}%`, 'danger');
          if (updatedStats.cabinOrder <= 0) {
            triggerGameOver('悪質乗客の暴走により車内治安が崩壊しました。');
            return;
          }
        }

        if (remaining <= 0) {
          handleCloseDoor(true);
        }
      } else if (curPhase === 'CLOSING') {
        const dur = 0.42;
        const p = Math.min(1, t / dur);
        const closedEase = 1 - Math.pow(p, 2);
        doorOpenRef.current = closedEase;
        setDoorOpenAmount(closedEase);

        if (p >= 1) {
          doorOpenRef.current = 0;
          setDoorOpenAmount(0);
          phaseRef.current = 'TRAVELING';
          setPhase('TRAVELING');
          elapsedInPhaseRef.current = 0;
        }
      } else if (curPhase === 'TRAVELING') {
        const dur = 1.15;
        if (t >= dur) {
          const nextIdx = stationIdxRef.current + 1;
          if (nextIdx < STATIONS.length) {
            setupStation(nextIdx);
          }
        }
      } else if (curPhase === 'TERMINAL_ARRIVAL') {
        const dur = 1.5;
        const p = Math.min(1, t / dur);
        doorOpenRef.current = Math.min(1, p * 1.4);
        setDoorOpenAmount(doorOpenRef.current);
      }

      if (gameActiveRef.current) {
        rafRef.current = requestAnimationFrame(tick);
      }
    };

    rafRef.current = requestAnimationFrame(tick);
    return () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [
    handleCloseDoor,
    playBoardCivilian,
    playBoardHostile,
    playUrgentBell,
    screen,
    setupStation,
    triggerBanner,
    triggerFlash,
    triggerGameOver,
    triggerShake,
  ]);

  // Preload & process photorealistic character, door, and interior frame cutouts once on mount
  useEffect(() => {
    let cancelled = false;
    void Promise.all([
      processStudioCutout(ASSETS.civilianOffice),
      processStudioCutout(ASSETS.civilianCommuter),
      processStudioCutout(ASSETS.hostileThug),
      processStudioCutout(ASSETS.zombieInfected),
      processDoorPanelCutout(ASSETS.trainDoorPanel),
      processTrainFrameCutout(ASSETS.trainInteriorFrame),
    ]).then(([office, commuter, hostile, zombie, doorPanel, interiorFrame]) => {
      if (!cancelled) {
        setCutouts({
          civilianOffice: office,
          civilianCommuter: commuter,
          hostileThug: hostile,
          zombieInfected: zombie,
          doorPanel,
          interiorFrame,
        });
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      clearAllTimers();
      if (audioCtxRef.current) {
        void audioCtxRef.current.close().catch(() => { });
      }
    };
  }, [clearAllTimers]);

  const rankInfo = useMemo(() => computeRank(stats), [stats]);

  const shareText = useMemo(() => {
    return `【終電の車掌（ラスト・トレイン）】\n終着駅・桜ヶ丘避難区へ到達！\n救出: ${stats.rescued}名 / 見送り: ${stats.missed}名 / 危機一髪遮断: ${stats.closeCalls}回\n車内治安: ${stats.cabinOrder}% / 評価ランク: ${rankInfo.rank}（${rankInfo.title}）\n#終電の車掌 #ラストトレイン`;
  }, [rankInfo, stats]);

  const gameOverShareText = useMemo(() => {
    return `【終電の車掌（ラスト・トレイン）】\n${stats.reachedStation}/${TOTAL_STATIONS}駅目で運行不能……\n救出: ${stats.rescued}名 / 見送り: ${stats.missed}名 / 危機一髪遮断: ${stats.closeCalls}回\n#終電の車掌 #ラストトレイン`;
  }, [stats]);

  const victoryXShareUrl = useMemo(
    () => `https://twitter.com/intent/tweet?text=${encodeURIComponent(shareText)}`,
    [shareText]
  );

  const gameOverXShareUrl = useMemo(
    () => `https://twitter.com/intent/tweet?text=${encodeURIComponent(gameOverShareText)}`,
    [gameOverShareText]
  );

  const handleCopyShare = useCallback(async () => {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(shareText);
      } else {
        const ta = document.createElement('textarea');
        ta.value = shareText;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.focus();
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }
      setCopied(true);
      registerTimeout(() => setCopied(false), 2200);
    } catch {
      setCopied(false);
    }
  }, [registerTimeout, shareText]);

  const orderStatusLabel =
    stats.cabinOrder >= 70 ? '安定' : stats.cabinOrder >= 35 ? '動揺' : '危険';

  const hasCloseInfected = entities.some(
    (e) => e.status === 'approaching' && e.kind === 'infected' && e.progress >= 0.65
  );

  const doorSlidePx = doorOpenAmount * (DOOR_W / 2 - 6);
  const visibleEntities = [...entities]
    .filter((e) => e.status === 'approaching')
    .sort((a, b) => a.progress - b.progress);

  return (
    <div className="min-h-[100dvh] bg-[#07090d] text-zinc-100 flex flex-col justify-between overflow-x-hidden select-none font-sans">
      <style>{`
        @keyframes screenSlam {
          0% { transform: translate3d(0, 0, 0); }
          20% { transform: translate3d(-5px, 4px, 0); }
          45% { transform: translate3d(5px, -3px, 0); }
          70% { transform: translate3d(-3px, 2px, 0); }
          100% { transform: translate3d(0, 0, 0); }
        }
        @keyframes screenHorror {
          0% { transform: translate3d(0, 0, 0) scale(1); }
          15% { transform: translate3d(-9px, 6px, 0) scale(1.015); }
          35% { transform: translate3d(9px, -7px, 0) scale(1.01); }
          55% { transform: translate3d(-7px, -4px, 0) scale(1.015); }
          75% { transform: translate3d(6px, 5px, 0) scale(1.005); }
          100% { transform: translate3d(0, 0, 0) scale(1); }
        }
        @keyframes tunnelStreak {
          0% { transform: translateX(0); opacity: 0.15; }
          50% { opacity: 0.85; }
          100% { transform: translateX(-850px); opacity: 0.1; }
        }
        @keyframes trainSway {
          0%, 100% { transform: translateY(0px); }
          50% { transform: translateY(2.5px); }
        }
        @keyframes dangerPulse {
          0%, 100% { opacity: 0.35; }
          50% { opacity: 0.85; }
        }
        @keyframes rainFall {
          0% { transform: translate3d(0, -40px, 0); opacity: 0.45; }
          100% { transform: translate3d(-35px, 520px, 0); opacity: 0.1; }
        }
        .animate-slam { animation: screenSlam 0.28s cubic-bezier(0.22, 1, 0.36, 1); }
        .animate-horror { animation: screenHorror 0.38s ease-out; }
        .animate-tunnel { animation: tunnelStreak 0.38s linear infinite; }
        .animate-sway { animation: trainSway 0.24s ease-in-out infinite; }
        .animate-danger-vignette { animation: dangerPulse 0.7s ease-in-out infinite; }
        .animate-rain { animation: rainFall 0.55s linear infinite; }
        @media (prefers-reduced-motion: reduce) {
          .animate-slam, .animate-horror, .animate-tunnel, .animate-sway, .animate-danger-vignette, .animate-rain {
            animation: none !important;
          }
        }
      `}</style>

      {/* ==================== SCREEN 1: TITLE ==================== */}
      {screen === 'TITLE' && (
        <main className="flex-1 flex flex-col items-center justify-center px-4 sm:px-8 py-6 sm:py-10 relative overflow-hidden bg-[#06080c]">
          {/* Subtle atmospheric backdrop behind the main steel frame */}
          <div
            className="absolute inset-0 pointer-events-none"
            aria-hidden="true"
            style={{
              background:
                'radial-gradient(circle at 30% 35%, rgba(28,36,52,0.45) 0%, rgba(7,9,13,0.96) 65%, #040508 100%)',
            }}
          />

          <div className="relative z-10 w-full max-w-6xl rounded-xl border border-zinc-700/80 bg-[#0d1118] shadow-[0_24px_60px_rgba(0,0,0,0.85)] overflow-hidden">
            {/* Top railway control bar */}
            <div className="flex items-center justify-between gap-4 px-5 py-3 bg-[#121721] border-b border-zinc-800">
              <div className="flex items-center gap-2.5 text-xs font-mono tracking-wider text-amber-400">
                <span>東京地下避難線</span>
                <span className="text-zinc-600" aria-hidden="true">·</span>
                <span>最終臨時便</span>
                <span className="text-zinc-600" aria-hidden="true">·</span>
                <span>全8駅</span>
              </div>
              <button
                type="button"
                onClick={() => setMuted((m) => !m)}
                className="px-3 py-1.5 text-xs font-medium text-zinc-200 bg-[#0a0d13] border border-zinc-700 rounded hover:bg-zinc-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                {muted ? '音声: OFF' : '音声: ON'}
              </button>
            </div>

            {/* 2-Column Hero Split: Photorealistic Key Art + Conductor Operation Panel */}
            <div className="grid grid-cols-1 lg:grid-cols-12 items-stretch">
              {/* Left 7 cols: Crisp Un-dimmed Photorealistic Scene */}
              <div className="lg:col-span-7 relative min-h-[260px] sm:min-h-[360px] lg:min-h-[470px] bg-[#070a0f] border-b lg:border-b-0 lg:border-r border-zinc-800 overflow-hidden">
                {!bgFailed.titleKeyArt ? (
                  <img
                    src={ASSETS.titleKeyArt}
                    alt="終電のドア付近から深夜ホームを見渡す車掌と迫る乗客・感染者"
                    referrerPolicy="no-referrer"
                    onError={() => setBgFailed((prev) => ({ ...prev, titleKeyArt: true }))}
                    className="w-full h-full object-cover object-center lg:h-full"
                  />
                ) : (
                  <div
                    className="w-full h-full flex flex-col items-center justify-center p-8 text-center"
                    style={{
                      background:
                        'linear-gradient(135deg, #111827 0%, #090d14 55%, #1f1014 100%)',
                    }}
                  >
                    <svg viewBox="0 0 64 64" className="w-12 h-12 text-zinc-500 mb-3" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
                      <rect x="10" y="10" width="44" height="44" rx="4" />
                      <line x1="32" y1="10" x2="32" y2="54" />
                      <rect x="15" y="18" width="12" height="16" rx="1" />
                      <rect x="37" y="18" width="12" height="16" rx="1" />
                    </svg>
                    <span className="text-sm font-semibold text-zinc-300">終電の車掌 ── 深夜ホーム</span>
                  </div>
                )}

                {/* Measured bottom scrim so 75%+ of the photo remains sharp and vivid */}
                <div
                  className="absolute inset-x-0 bottom-0 pt-24 pb-5 px-5 sm:px-7 pointer-events-none"
                  style={{
                    background:
                      'linear-gradient(to top, rgba(5,7,11,0.95) 0%, rgba(5,7,11,0.68) 52%, rgba(5,7,11,0) 100%)',
                  }}
                >
                  <p className="text-xs font-mono tracking-widest text-red-400 mb-1.5">
                    LAST TRAIN CONDUCTOR · 緊急運行指令
                  </p>
                  <h1
                    className="text-4xl sm:text-5xl font-bold tracking-tight text-white drop-shadow-[0_2px_14px_rgba(0,0,0,0.95)]"
                    style={{
                      fontFamily: '"Shippori Mincho", "Yu Mincho", "Hiragino Mincho ProN", serif',
                      textWrap: 'balance',
                    }}
                  >
                    終電の車掌
                  </h1>
                </div>
              </div>

              {/* Right 5 cols: Rules, Passenger Visual Guide & JR Start Console */}
              <div className="lg:col-span-5 p-5 sm:p-7 flex flex-col justify-between gap-5 bg-[#0c1017]">
                <div className="space-y-5">
                  {/* Rule summary strictly within 3 concise lines */}
                  <div className="space-y-2 text-sm text-zinc-200 leading-relaxed bg-[#080b10] border border-zinc-800 rounded-lg p-4">
                    <p>1. ホームから迫る乗客を見極め、一般乗客だけを乗せて全8駅を走り抜けろ。</p>
                    <p>
                      2. <span className="text-red-400 font-semibold">感染者（ゾンビ）</span>を乗せれば即終了、
                      <span className="text-amber-400 font-semibold">悪質人間</span>を乗せれば車内治安が悪化する。
                    </p>
                    <p>3. 操作は戸閉ボタンひとつ（またはスペースキー・画面タップ）――今だと思ったら閉めろ。</p>
                  </div>

                  {/* Realistic character identification guide */}
                  <div>
                    <div className="text-xs font-medium text-zinc-400 mb-2.5">ホーム乗客の識別基準</div>
                    <div className="space-y-2.5 text-xs">
                      <div className="bg-[#080b10] border border-zinc-800 rounded-lg p-2.5 flex items-center gap-3">
                        <div className="w-11 h-14 bg-[#05070a] rounded border border-zinc-700/80 overflow-hidden shrink-0 flex items-end justify-center">
                          {cutouts.civilianOffice ? (
                            <img
                              src={cutouts.civilianOffice}
                              alt="一般乗客"
                              referrerPolicy="no-referrer"
                              className="h-full w-full object-contain brightness-95 contrast-110"
                            />
                          ) : (
                            <span className="text-[10px] text-emerald-400 pb-4">市民</span>
                          )}
                        </div>
                        <div className="min-w-0">
                          <div className="font-semibold text-emerald-400 mb-0.5">一般乗客</div>
                          <p className="text-zinc-400 leading-snug">乗車を求めて走る市民。救出で評価上昇。</p>
                        </div>
                      </div>

                      <div className="bg-[#080b10] border border-zinc-800 rounded-lg p-2.5 flex items-center gap-3">
                        <div className="w-11 h-14 bg-[#05070a] rounded border border-zinc-700/80 overflow-hidden shrink-0 flex items-end justify-center">
                          {cutouts.hostileThug ? (
                            <img
                              src={cutouts.hostileThug}
                              alt="悪質人間"
                              referrerPolicy="no-referrer"
                              className="h-full w-full object-contain brightness-95 contrast-115"
                            />
                          ) : (
                            <span className="text-[10px] text-amber-400 pb-4">乱入</span>
                          )}
                        </div>
                        <div className="min-w-0">
                          <div className="font-semibold text-amber-400 mb-0.5">悪質人間</div>
                          <p className="text-zinc-400 leading-snug">他者を押し退けて乱入。車内治安が急低下。</p>
                        </div>
                      </div>

                      <div className="bg-[#080b10] border border-zinc-800 rounded-lg p-2.5 flex items-center gap-3">
                        <div className="w-11 h-14 bg-[#05070a] rounded border border-zinc-700/80 overflow-hidden shrink-0 flex items-end justify-center">
                          {cutouts.zombieInfected ? (
                            <img
                              src={cutouts.zombieInfected}
                              alt="感染者ゾンビ"
                              referrerPolicy="no-referrer"
                              className="h-full w-full object-contain brightness-95 contrast-125"
                            />
                          ) : (
                            <span className="text-[10px] text-red-400 pb-4">感染</span>
                          )}
                        </div>
                        <div className="min-w-0">
                          <div className="font-semibold text-red-400 mb-0.5">感染者</div>
                          <p className="text-zinc-400 leading-snug">ゾンビ化した人影。1人でも乗せたら即終了。</p>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>

                {/* Brushed steel start deck with JR-style round actuator */}
                <div
                  className="rounded-lg border border-zinc-700/80 p-3 flex items-center justify-between gap-4"
                  style={{
                    background: 'linear-gradient(180deg, #212630 0%, #13171f 100%)',
                    boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.1)',
                  }}
                >
                  <div className="min-w-0 pl-1">
                    <div className="text-[11px] font-mono text-zinc-400 tracking-wider">発車乗務指令</div>
                    <div className="text-sm font-semibold text-zinc-100 truncate">最終便・ドア操作室へ</div>
                  </div>

                  <button
                    type="button"
                    onClick={startGame}
                    className="px-6 py-3.5 rounded-lg text-white font-bold text-base tracking-widest border border-red-400/60 transition-all cursor-pointer whitespace-nowrap shrink-0 inline-flex items-center gap-3 active:translate-y-[1px]"
                    style={{
                      background: 'linear-gradient(180deg, #dc2626 0%, #881313 100%)',
                      boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.28), 0 6px 18px rgba(153,27,27,0.5)',
                    }}
                  >
                    <span
                      className="w-3.5 h-3.5 rounded-full border border-red-200/80 shrink-0"
                      style={{
                        background: 'radial-gradient(circle at 35% 30%, #fecaca 0%, #ef4444 60%, #7f1d1d 100%)',
                      }}
                      aria-hidden="true"
                    />
                    <span>乗務開始</span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        </main>
      )}

      {/* ==================== SCREEN 2: PLAYING ==================== */}
      {screen === 'PLAYING' && (
        <div
          className={`flex-1 flex flex-col justify-between max-w-5xl w-full mx-auto px-3 sm:px-6 py-2.5 sm:py-4 gap-2.5 sm:gap-3 ${shakeMode === 'slam' ? 'animate-slam' : shakeMode === 'horror' ? 'animate-horror' : ''
            }`}
        >
          {/* Top HUD */}
          <header className="bg-[#0e121a] border border-zinc-800 rounded-lg px-3.5 py-2.5 sm:px-5 sm:py-3">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-zinc-800/80">
              <div className="flex items-center gap-2.5 min-w-0">
                <span className="font-mono font-bold text-sm sm:text-base text-amber-400 tabular-nums whitespace-nowrap shrink-0">
                  {currentStation.index}/{TOTAL_STATIONS}駅
                </span>
                <span className="text-zinc-600" aria-hidden="true">/</span>
                <span className="font-semibold text-sm sm:text-base text-white truncate">
                  {currentStation.name}
                </span>
                {currentStation.ambient === 'blackout' && (
                  <span className="text-xs font-mono text-red-400 whitespace-nowrap shrink-0">
                    · 停電警報
                  </span>
                )}
              </div>

              <div className="flex items-center gap-3 shrink-0">
                {/* 8-station compact route strip */}
                <div className="hidden sm:flex items-center gap-1" aria-label="駅進行度">
                  {STATIONS.map((st, idx) => (
                    <span
                      key={st.index}
                      className={`h-2 w-4 rounded-xs transition-colors ${idx < stationIdx
                        ? 'bg-emerald-500'
                        : idx === stationIdx
                          ? 'bg-amber-400'
                          : 'bg-zinc-800'
                        }`}
                    />
                  ))}
                </div>

                <button
                  type="button"
                  onClick={() => setMuted((m) => !m)}
                  className="px-2.5 py-1 text-xs font-medium text-zinc-300 bg-zinc-900 border border-zinc-700 rounded hover:bg-zinc-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {muted ? '音声 OFF' : '音声 ON'}
                </button>
              </div>
            </div>

            {/* 3 Primary Telemetry Meters */}
            <div className="grid grid-cols-3 gap-3 pt-2.5 text-xs sm:text-sm">
              {/* Passengers */}
              <div>
                <div className="flex items-baseline justify-between mb-1">
                  <span className="text-zinc-400">車内乗客</span>
                  <span className="font-mono font-semibold text-white tabular-nums">
                    {stats.rescued}/{MAX_CAPACITY}名
                  </span>
                </div>
                <div className="h-1.5 bg-zinc-800 rounded-sm overflow-hidden">
                  <div
                    className="h-full bg-emerald-500 transition-all duration-150"
                    style={{ width: `${Math.min(100, (stats.rescued / MAX_CAPACITY) * 100)}%` }}
                  />
                </div>
              </div>

              {/* Cabin Order */}
              <div>
                <div className="flex items-baseline justify-between mb-1">
                  <span className="text-zinc-400">車内治安</span>
                  <span
                    className={`font-mono font-semibold tabular-nums ${stats.cabinOrder >= 70
                      ? 'text-zinc-100'
                      : stats.cabinOrder >= 35
                        ? 'text-amber-400'
                        : 'text-red-400'
                      }`}
                  >
                    {stats.cabinOrder}% · {orderStatusLabel}
                  </span>
                </div>
                <div className="h-1.5 bg-zinc-800 rounded-sm overflow-hidden">
                  <div
                    className={`h-full transition-all duration-150 ${stats.cabinOrder >= 70
                      ? 'bg-sky-400'
                      : stats.cabinOrder >= 35
                        ? 'bg-amber-400'
                        : 'bg-red-500'
                      }`}
                    style={{ width: `${stats.cabinOrder}%` }}
                  />
                </div>
              </div>

              {/* Time Limit */}
              <div>
                <div className="flex items-baseline justify-between mb-1">
                  <span className="text-zinc-400">発車まで</span>
                  <span
                    className={`font-mono font-bold tabular-nums ${currentStation.isTerminal
                      ? 'text-emerald-400'
                      : timeLeft <= 3.0 && phase === 'BOARDING'
                        ? 'text-red-400'
                        : 'text-amber-300'
                      }`}
                  >
                    {currentStation.isTerminal
                      ? '到着'
                      : phase === 'TRAVELING'
                        ? '走行中'
                        : `${timeLeft.toFixed(1)}s`}
                  </span>
                </div>
                <div className="h-1.5 bg-zinc-800 rounded-sm overflow-hidden">
                  <div
                    className={`h-full transition-all duration-75 ${timeLeft <= 3.0 ? 'bg-red-500' : 'bg-amber-400'
                      }`}
                    style={{
                      width: currentStation.isTerminal
                        ? '100%'
                        : `${Math.max(0, Math.min(100, (timeLeft / Math.max(1, currentStation.timeLimit)) * 100))}%`,
                    }}
                  />
                </div>
              </div>
            </div>
          </header>

          {/* Center Viewport: Conductor POV Door Window + Platform */}
          <div
            onClick={() => {
              if (phase === 'BOARDING') handleCloseDoor(false);
            }}
            role="button"
            tabIndex={-1}
            aria-label="ドア閉め（画面タップでも閉扉できます）"
            className={`relative flex-1 min-h-[300px] sm:min-h-[380px] bg-[#06080c] border border-zinc-800 rounded-xl overflow-hidden flex items-center justify-center shadow-2xl ${phase === 'BOARDING' ? 'cursor-pointer' : ''
              }`}
          >
            {/* Non-blocking status subbar */}
            <div className="absolute top-2.5 left-3 right-3 z-20 flex items-center justify-between pointer-events-none gap-2">
              <div className="bg-[#0a0d14]/88 border border-zinc-800/90 px-3 py-1 rounded text-xs text-zinc-300 truncate">
                {currentStation.warningNote}
              </div>
              {phase === 'BOARDING' && (
                <div className="bg-[#0a0d14]/88 border border-zinc-800/90 px-2.5 py-1 rounded text-xs font-mono text-zinc-300 whitespace-nowrap shrink-0">
                  {timeLeft <= 3.0 ? '発車ベル鳴動中' : '乗降扱い中'}
                </div>
              )}
            </div>

            {/* Event Feedback Toast */}
            {banner && (
              <div
                className={`absolute bottom-4 left-1/2 -translate-x-1/2 z-30 px-4 py-2 rounded-md border text-xs sm:text-sm font-semibold whitespace-nowrap shadow-lg pointer-events-none ${banner.tone === 'danger'
                  ? 'bg-red-950/95 border-red-500 text-red-100'
                  : banner.tone === 'closecall'
                    ? 'bg-amber-950/95 border-amber-400 text-amber-100'
                    : banner.tone === 'warn'
                      ? 'bg-amber-950/90 border-amber-600 text-amber-200'
                      : 'bg-zinc-900/95 border-emerald-500/70 text-emerald-200'
                  }`}
              >
                {banner.text}
              </div>
            )}

            {/* Danger / Impact Vignettes */}
            {(hasCloseInfected || stats.cabinOrder <= 35) && phase === 'BOARDING' && (
              <div
                className="absolute inset-0 z-10 pointer-events-none animate-danger-vignette"
                style={{
                  boxShadow: 'inset 0 0 85px rgba(220, 38, 38, 0.55)',
                }}
              />
            )}

            {flashTone !== 'none' && (
              <div
                className={`absolute inset-0 z-30 pointer-events-none transition-opacity duration-150 ${flashTone === 'red'
                  ? 'bg-red-600/35'
                  : flashTone === 'emerald'
                    ? 'bg-emerald-500/30'
                    : 'bg-white/20'
                  }`}
              />
            )}

            {/* Main SVG Scene */}
            <svg
              viewBox="0 0 800 500"
              className={`w-full h-full object-contain ${phase === 'TRAVELING' || phase === 'ARRIVING' ? 'animate-sway' : ''
                }`}
              preserveAspectRatio="xMidYMid slice"
            >
              <defs>
                <linearGradient id="platformFloor" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#090c12" />
                  <stop offset="40%" stopColor="#141923" />
                  <stop offset="100%" stopColor="#1f2735" />
                </linearGradient>
                <linearGradient id="steelDoor" x1="0" y1="0" x2="1" y2="0">
                  <stop offset="0%" stopColor="#1d232e" />
                  <stop offset="50%" stopColor="#2a3241" />
                  <stop offset="100%" stopColor="#181e29" />
                </linearGradient>
                <linearGradient id="doorGlass" x1="0" y1="0" x2="1" y2="1">
                  <stop offset="0%" stopColor="#94a3b8" stopOpacity="0.16" />
                  <stop offset="50%" stopColor="#0f172a" stopOpacity="0.06" />
                  <stop offset="100%" stopColor="#cbd5e1" stopOpacity="0.14" />
                </linearGradient>
                <radialGradient id="cabHeadlight" cx="50%" cy="62%" r="54%">
                  <stop offset="0%" stopColor="#fef3c7" stopOpacity="0.22" />
                  <stop offset="65%" stopColor="#94a3b8" stopOpacity="0.06" />
                  <stop offset="100%" stopColor="#020305" stopOpacity="0" />
                </radialGradient>
                <radialGradient id="sanctuaryGlow" cx="50%" cy="45%" r="55%">
                  <stop offset="0%" stopColor="#10b981" stopOpacity="0.4" />
                  <stop offset="60%" stopColor="#059669" stopOpacity="0.14" />
                  <stop offset="100%" stopColor="#06120e" stopOpacity="0" />
                </radialGradient>
                <radialGradient id="platformVignette" cx="50%" cy="52%" r="60%">
                  <stop offset="55%" stopColor="#000000" stopOpacity="0" />
                  <stop offset="100%" stopColor="#000000" stopOpacity="0.72" />
                </radialGradient>
                <clipPath id="doorOpeningClip">
                  <rect x={DOOR_X} y={DOOR_Y} width={DOOR_W} height={DOOR_H} />
                </clipPath>
              </defs>

              {/* Exterior Background */}
              <g clipPath="url(#doorOpeningClip)">
                <rect x={DOOR_X} y={DOOR_Y} width={DOOR_W} height={DOOR_H} fill="#06080d" />

                {phase === 'TRAVELING' ? (
                  /* Tunnel travel streaks */
                  <g>
                    <rect x={DOOR_X} y={DOOR_Y} width={DOOR_W} height={DOOR_H} fill="#040508" />
                    {[0, 1, 2, 3, 4].map((n) => (
                      <g
                        key={n}
                        className="animate-tunnel"
                        style={{ animationDelay: `${n * 0.08}s` }}
                      >
                        <rect x={760 + n * 120} y={175} width="48" height="8" rx="3" fill="#f59e0b" opacity="0.65" />
                        <rect x={770 + n * 120} y={76} width="12" height="382" fill="#1e293b" opacity="0.45" />
                      </g>
                    ))}
                    <text
                      x="400"
                      y="265"
                      textAnchor="middle"
                      fill="#94a3b8"
                      fontSize="16"
                      fontFamily="monospace"
                      letterSpacing="3"
                    >
                      次駅へ走行中 ── {currentStation.nextName}
                    </text>
                  </g>
                ) : (
                  /* Facing Platform Perspective (Zero Tracks, Straight Across Platform) */
                  <g>
                    {currentStation.isTerminal && !bgFailed.sanctuary ? (
                      <image
                        href={ASSETS.platformSanctuary}
                        x="60"
                        y={DOOR_Y}
                        width="680"
                        height={DOOR_H}
                        preserveAspectRatio="xMidYMid slice"
                      />
                    ) : !currentStation.isTerminal && !bgFailed.midnight ? (
                      <image
                        href={ASSETS.platformMidnight}
                        x="60"
                        y={DOOR_Y}
                        width="680"
                        height={DOOR_H}
                        preserveAspectRatio="xMidYMid slice"
                        style={{
                          filter:
                            currentStation.ambient === 'blackout'
                              ? 'brightness(0.28) contrast(1.25)'
                              : currentStation.ambient === 'hospital'
                                ? 'brightness(0.84) contrast(1.12) sepia(0.22) hue-rotate(-25deg)'
                                : `brightness(${(0.78 + flickerLevel * 0.24).toFixed(2)}) contrast(1.08)`,
                        }}
                      />
                    ) : (
                      /* Procedural fallback if image fails */
                      <g>
                        <rect x={DOOR_X} y={DOOR_Y} width={DOOR_W} height={240} fill="#080b11" />
                        <rect x={DOOR_X} y={316} width={DOOR_W} height={142} fill="url(#platformFloor)" />
                      </g>
                    )}

                    {/* Atmospheric station shading */}
                    <rect x={DOOR_X} y={DOOR_Y} width={DOOR_W} height={DOOR_H} fill="url(#platformVignette)" />
                    {currentStation.ambient === 'hospital' && (
                      <rect x={DOOR_X} y={DOOR_Y} width={DOOR_W} height={DOOR_H} fill="#dc2626" opacity={0.14 * flickerLevel} />
                    )}
                    {currentStation.ambient === 'mist' && (
                      <ellipse cx="400" cy="260" rx="220" ry="130" fill="#cbd5e1" opacity="0.1" />
                    )}
                    {currentStation.ambient === 'sanctuary' && (
                      <rect x={DOOR_X} y={DOOR_Y} width={DOOR_W} height={DOOR_H} fill="url(#sanctuaryGlow)" />
                    )}

                    {/* Realistic Station Signboard (駅名標) */}
                    <g transform="translate(295, 92)">
                      <rect x="0" y="0" width="210" height="38" rx="3" fill="#090d14" fillOpacity="0.92" stroke="#475569" strokeWidth="1.5" />
                      <rect
                        x="0"
                        y="30"
                        width="210"
                        height="5"
                        fill={currentStation.isTerminal ? '#10b981' : '#dc2626'}
                      />
                      <text x="105" y="21" textAnchor="middle" fill="#f8fafc" fontSize="14" fontWeight="700">
                        {currentStation.name}
                      </text>
                    </g>

                    {/* Door Threshold Danger Glow over Tactile Strip */}
                    {hasCloseInfected && (
                      <rect
                        x={DOOR_X}
                        y={DOOR_Y + DOOR_H - 36}
                        width={DOOR_W}
                        height={36}
                        fill="#ef4444"
                        opacity={0.32}
                      />
                    )}

                    {/* Blackout Flashlight Cone */}
                    {currentStation.ambient === 'blackout' && (
                      <>
                        <rect x={DOOR_X} y={DOOR_Y} width={DOOR_W} height={DOOR_H} fill="#020306" opacity="0.62" />
                        <ellipse cx="400" cy="365" rx="185" ry="155" fill="url(#cabHeadlight)" />
                      </>
                    )}

                    {/* Storm Rain */}
                    {currentStation.ambient === 'storm' && (
                      <g pointerEvents="none">
                        {[0, 1, 2, 3, 4, 5, 6].map((r) => (
                          <line
                            key={r}
                            x1={230 + r * 55}
                            y1={70}
                            x2={212 + r * 55}
                            y2={120}
                            stroke="#cbd5e1"
                            strokeWidth="1.5"
                            className="animate-rain"
                            style={{ animationDelay: `${(r % 4) * 0.14}s` }}
                          />
                        ))}
                      </g>
                    )}

                    {/* Sanctuary Arrival Visuals */}
                    {currentStation.isTerminal && (
                      <g>
                        <rect x="242" y="246" width="316" height="68" rx="6" fill="#02140d" fillOpacity="0.86" stroke="#10b981" strokeWidth="1.5" />
                        <text x="400" y="274" textAnchor="middle" fill="#a7f3d0" fontSize="16" fontWeight="700">
                          桜ヶ丘避難区・安全ゲート開放
                        </text>
                        <text x="400" y="299" textAnchor="middle" fill="#6ee7b7" fontSize="13">
                          乗客 {stats.rescued}名 の保護を完了しています
                        </text>
                      </g>
                    )}

                    {/* Approaching Figures Grounded on Concrete Platform Floor (far wall y=318 -> tactile strip y=446) */}
                    {visibleEntities.map((ent) => {
                      const scale = 0.30 + ent.progress * 0.88;
                      const cx = 400 + ent.lane * (32 + ent.progress * 108);
                      const footY = 318 + ent.progress * 128;

                      const isMimicHidden =
                        ent.kind === 'infected' &&
                        ent.mimicRevealAt !== undefined &&
                        ent.progress < ent.mimicRevealAt;

                      const blackoutOpacity =
                        currentStation.ambient === 'blackout' && ent.progress < 0.34
                          ? 0.30 + ent.progress * 1.4
                          : 1;

                      const bob =
                        ent.kind === 'infected' && !isMimicHidden
                          ? Math.sin(ent.gaitPhase * 1.9) * 3.0
                          : -Math.abs(Math.sin(ent.gaitPhase)) * 5.0;

                      const tiltDeg =
                        ent.kind === 'infected' && !isMimicHidden
                          ? Math.sin(ent.gaitPhase * 2.5) * 5.5 - 3.5
                          : ent.kind === 'hostile'
                            ? Math.sin(ent.gaitPhase) * 2.8 + 2.5
                            : Math.sin(ent.gaitPhase) * 2.0;

                      const cutoutSrc =
                        ent.kind === 'infected' && !isMimicHidden
                          ? cutouts.zombieInfected
                          : ent.kind === 'hostile'
                            ? cutouts.hostileThug
                            : ent.variant === 1
                              ? cutouts.civilianCommuter
                              : cutouts.civilianOffice;

                      const flipX = ent.variant % 2 === 1 ? -1 : 1;

                      const lightingFilter =
                        currentStation.ambient === 'blackout'
                          ? `brightness(${(0.30 + ent.progress * 0.65).toFixed(2)}) contrast(1.18) saturate(0.85)`
                          : ent.kind === 'infected' && !isMimicHidden
                            ? 'brightness(0.86) contrast(1.18) saturate(0.92) drop-shadow(0 8px 14px rgba(0,0,0,0.92))'
                            : 'brightness(0.88) contrast(1.1) saturate(0.9) drop-shadow(0 8px 14px rgba(0,0,0,0.9))';

                      const showQuote =
                        currentStation.ambient === 'blackout'
                          ? ent.progress >= 0.36
                          : ent.progress >= 0.22;

                      return (
                        <g
                          key={ent.id}
                          transform={`translate(${cx}, ${footY + bob}) scale(${scale})`}
                          opacity={blackoutOpacity}
                        >
                          {/* Ground contact shadow */}
                          <ellipse cx="0" cy="0" rx="34" ry="8" fill="#000000" opacity="0.68" />

                          {/* Close proximity warning ring under feet */}
                          {ent.progress >= 0.72 && (ent.kind === 'infected' || ent.kind === 'hostile') && (
                            <ellipse
                              cx="0"
                              cy="0"
                              rx="42"
                              ry="11"
                              fill="none"
                              stroke={ent.kind === 'infected' ? '#ef4444' : '#f59e0b'}
                              strokeWidth="3"
                              opacity="0.9"
                            />
                          )}

                          <g transform={`rotate(${tiltDeg}, 0, -90) scale(${flipX}, 1)`}>
                            {cutoutSrc ? (
                              <image
                                href={cutoutSrc}
                                x="-82"
                                y="-212"
                                width="164"
                                height="214"
                                preserveAspectRatio="xMidYMax meet"
                                style={{ filter: lightingFilter }}
                              />
                            ) : (
                              <g>
                                <ellipse cx="0" cy="-165" rx="18" ry="20" fill="#334155" />
                                <path d="M-24 -140 L24 -140 L20 -55 L-20 -55 Z" fill="#1e293b" />
                                <line x1="-10" y1="-55" x2="-12" y2="0" stroke="#1e293b" strokeWidth="13" strokeLinecap="round" />
                                <line x1="10" y1="-55" x2="12" y2="0" stroke="#1e293b" strokeWidth="13" strokeLinecap="round" />
                              </g>
                            )}
                          </g>

                          {/* Speech / Clue Callout */}
                          {showQuote && (
                            <g transform="translate(0, -224)">
                              <rect
                                x="-92"
                                y="-28"
                                width="184"
                                height="28"
                                rx="4"
                                fill={
                                  ent.kind === 'infected' && !isMimicHidden
                                    ? '#450a0a'
                                    : ent.kind === 'hostile'
                                      ? '#451a03'
                                      : '#0f172a'
                                }
                                fillOpacity="0.92"
                                stroke={
                                  ent.kind === 'infected' && !isMimicHidden
                                    ? '#ef4444'
                                    : ent.kind === 'hostile'
                                      ? '#f59e0b'
                                      : '#64748b'
                                }
                                strokeWidth="1.5"
                              />
                              <text
                                x="0"
                                y="-10"
                                textAnchor="middle"
                                fill={
                                  ent.kind === 'infected' && !isMimicHidden
                                    ? '#fecaca'
                                    : ent.kind === 'hostile'
                                      ? '#fde68a'
                                      : '#f1f5f9'
                                }
                                fontSize="13"
                                fontWeight="700"
                              >
                                {isMimicHidden ? '乗せてくれ…' : ent.quote}
                              </text>
                            </g>
                          )}
                        </g>
                      );
                    })}
                  </g>
                )}
              </g>

              {/* Photorealistic Sliding Steel Train Doors */}
              <g clipPath="url(#doorOpeningClip)">
                {/* Left Door */}
                <g transform={`translate(${-doorSlidePx}, 0)`}>
                  {cutouts.doorPanel ? (
                    <image
                      href={cutouts.doorPanel}
                      x={DOOR_X - 2}
                      y={DOOR_Y - 2}
                      width={DOOR_W / 2 + 4}
                      height={DOOR_H + 4}
                      preserveAspectRatio="none"
                      style={{ filter: 'brightness(0.84) contrast(1.08)' }}
                    />
                  ) : (
                    <>
                      <rect x={DOOR_X} y={DOOR_Y} width={DOOR_W / 2} height={DOOR_H} fill="url(#steelDoor)" stroke="#0f172a" strokeWidth="2" />
                      <rect x={DOOR_X + 26} y={DOOR_Y + 34} width={118} height={175} rx="6" fill="url(#doorGlass)" stroke="#475569" strokeWidth="3" />
                      <rect x={392} y={DOOR_Y} width="8" height={DOOR_H} fill="#090b10" />
                    </>
                  )}
                  <rect x={DOOR_X + 42} y={DOOR_Y + 298} width="90" height="22" rx="2" fill="#eab308" opacity="0.9" />
                  <text x={DOOR_X + 87} y={DOOR_Y + 313} textAnchor="middle" fill="#18181b" fontSize="10" fontWeight="800">
                    ドアにご注意
                  </text>
                </g>

                {/* Right Door (Symmetrically Mirrored) */}
                <g transform={`translate(${400 + doorSlidePx}, 0)`}>
                  {cutouts.doorPanel ? (
                    <g transform="scale(-1, 1)">
                      <image
                        href={cutouts.doorPanel}
                        x={-(DOOR_W / 2 + 2)}
                        y={DOOR_Y - 2}
                        width={DOOR_W / 2 + 4}
                        height={DOOR_H + 4}
                        preserveAspectRatio="none"
                        style={{ filter: 'brightness(0.84) contrast(1.08)' }}
                      />
                    </g>
                  ) : (
                    <>
                      <rect x={0} y={DOOR_Y} width={DOOR_W / 2} height={DOOR_H} fill="url(#steelDoor)" stroke="#0f172a" strokeWidth="2" />
                      <rect x={30} y={DOOR_Y + 34} width={118} height={175} rx="6" fill="url(#doorGlass)" stroke="#475569" strokeWidth="3" />
                      <rect x={0} y={DOOR_Y} width="8" height={DOOR_H} fill="#090b10" />
                    </>
                  )}
                  <rect x={44} y={DOOR_Y + 298} width="90" height="22" rx="2" fill="#dc2626" opacity="0.88" />
                  <text x={89} y={DOOR_Y + 313} textAnchor="middle" fill="#ffffff" fontSize="10" fontWeight="800">
                    終電・感染警戒
                  </text>
                </g>
              </g>

              {/* Photorealistic Train Cab Vestibule Frame (Foreground) */}
              {cutouts.interiorFrame ? (
                (() => {
                  const f = cutouts.interiorFrame;
                  const fW = DOOR_W / Math.max(0.05, f.holeMaxX - f.holeMinX);
                  const fH = DOOR_H / Math.max(0.05, f.holeMaxY - f.holeMinY);
                  const fX = DOOR_X - f.holeMinX * fW;
                  const fY = DOOR_Y - f.holeMinY * fH;
                  return (
                    <image
                      href={f.url}
                      x={fX}
                      y={fY}
                      width={fW}
                      height={fH}
                      preserveAspectRatio="none"
                    />
                  );
                })()
              ) : (
                <>
                  <path
                    d={`M0 0 H800 V500 H0 Z M${DOOR_X} ${DOOR_Y} V${DOOR_Y + DOOR_H} H${DOOR_X + DOOR_W} V${DOOR_Y} Z`}
                    fill="#0b0e14"
                    fillRule="evenodd"
                  />
                  <rect x={DOOR_X} y={DOOR_Y} width={DOOR_W} height={DOOR_H} fill="none" stroke="#334155" strokeWidth="4" />
                </>
              )}

              {/* Interior LED Destination Header overlaid cleanly in overhead bezel */}
              <rect x="260" y="14" width="280" height="28" rx="3" fill="#05070a" fillOpacity="0.94" stroke="#334155" strokeWidth="1.5" />
              <text
                x="400"
                y="33"
                textAnchor="middle"
                fill={
                  phase === 'CLOSING' || (phase === 'BOARDING' && timeLeft <= 3.0)
                    ? '#f87171'
                    : currentStation.isTerminal
                      ? '#34d399'
                      : '#fbbf24'
                }
                fontSize="13"
                fontFamily="monospace"
                fontWeight="700"
              >
                {phase === 'CLOSING'
                  ? 'ドアが閉まります ご注意ください'
                  : phase === 'TRAVELING'
                    ? `次は ${currentStation.nextName}`
                    : currentStation.isTerminal
                      ? '終点 桜ヶ丘避難区'
                      : `停車中：${currentStation.name}`}
              </text>

              {/* Pilot Door Lamp */}
              <circle
                cx="562"
                cy="28"
                r="6.5"
                fill={
                  phase === 'CLOSING' || (phase === 'BOARDING' && timeLeft <= 3.0)
                    ? '#ef4444'
                    : phase === 'BOARDING'
                      ? '#f59e0b'
                      : '#1e293b'
                }
              />
            </svg>
          </div>

          {/* Bottom Control: Realistic JR-Style Circular Conductor Switch Box */}
          <footer className="pb-1">
            <div
              className="relative rounded-xl border border-zinc-700/80 px-4 py-3 sm:px-7 sm:py-3.5 shadow-2xl flex items-center justify-between gap-4"
              style={{
                background: 'linear-gradient(180deg, #272c36 0%, #161a22 52%, #101319 100%)',
                boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.14), 0 10px 26px rgba(0,0,0,0.65)',
              }}
            >
              {/* Corner industrial screws */}
              <span className="hidden sm:block absolute top-2 left-2.5 w-2 h-2 rounded-full bg-zinc-600/80 border border-zinc-900" aria-hidden="true" />
              <span className="hidden sm:block absolute top-2 right-2.5 w-2 h-2 rounded-full bg-zinc-600/80 border border-zinc-900" aria-hidden="true" />
              <span className="hidden sm:block absolute bottom-2 left-2.5 w-2 h-2 rounded-full bg-zinc-600/80 border border-zinc-900" aria-hidden="true" />
              <span className="hidden sm:block absolute bottom-2 right-2.5 w-2 h-2 rounded-full bg-zinc-600/80 border border-zinc-900" aria-hidden="true" />

              {/* Left Plaque: Conductor Switch Status */}
              <div className="min-w-0 flex-1 pl-1 sm:pl-3">
                <div className="inline-block bg-[#0b0d12] border border-zinc-700/80 px-2.5 py-0.5 rounded-xs text-[11px] font-mono tracking-wider text-zinc-300 mb-1">
                  車掌戸閉操作盤 · SPACE
                </div>
                <div className="text-xs sm:text-sm font-semibold text-zinc-200 truncate">
                  {phase === 'BOARDING'
                    ? 'ドア開扉中 ── 閉めるタイミングで押下'
                    : phase === 'ARRIVING'
                      ? 'ホーム進入中・開扉しています…'
                      : phase === 'CLOSING'
                        ? '閉扉処理中…'
                        : phase === 'TERMINAL_ARRIVAL'
                          ? '終着駅 到着・安全ゲート開放中…'
                          : `次駅（${currentStation.nextName}）へ走行中…`}
                </div>
              </div>

              {/* Center/Right: Authentic JR-Style Round Guarded Push Button */}
              <div className="flex items-center gap-4 shrink-0 pr-1 sm:pr-3">
                {/* Guard Collar Ring */}
                <div
                  className="p-1.5 sm:p-2 rounded-full border border-zinc-600/90 shadow-inner"
                  style={{
                    background: 'linear-gradient(145deg, #3f4654 0%, #191d24 100%)',
                    boxShadow: 'inset 0 2px 5px rgba(0,0,0,0.8), 0 1px 0 rgba(255,255,255,0.16)',
                  }}
                >
                  <button
                    type="button"
                    disabled={phase !== 'BOARDING'}
                    onClick={() => handleCloseDoor(false)}
                    aria-label="ドア閉め・発車（SPACE）"
                    className={`w-20 h-20 sm:w-24 sm:h-24 rounded-full flex flex-col items-center justify-center font-bold transition-all select-none ${phase === 'BOARDING'
                      ? 'cursor-pointer text-white active:translate-y-[3px]'
                      : 'cursor-not-allowed text-zinc-500'
                      }`}
                    style={
                      phase === 'BOARDING'
                        ? {
                          background:
                            'radial-gradient(circle at 35% 28%, #f87171 0%, #dc2626 42%, #991b1b 78%, #6b1111 100%)',
                          boxShadow:
                            '0 5px 0 #450a0a, 0 8px 18px rgba(220,38,38,0.45), inset 0 2px 4px rgba(255,255,255,0.38)',
                          border: '2px solid #fca5a5',
                        }
                        : {
                          background:
                            'radial-gradient(circle at 35% 30%, #3f3f46 0%, #27272a 65%, #18181b 100%)',
                          boxShadow: 'inset 0 3px 6px rgba(0,0,0,0.75)',
                          border: '2px solid #3f3f46',
                        }
                    }
                  >
                    <span className="text-xl sm:text-2xl leading-none tracking-wider">閉</span>
                    <span className="text-[10px] sm:text-[11px] font-mono tracking-tight mt-1 opacity-90">
                      ドア閉め
                    </span>
                  </button>
                </div>

                {/* Pilot Door Lamp */}
                <div className="hidden sm:flex flex-col items-center gap-1">
                  <span
                    className="w-4 h-4 rounded-full border border-zinc-900 transition-colors"
                    style={{
                      backgroundColor:
                        phase === 'CLOSING'
                          ? '#ef4444'
                          : phase === 'BOARDING'
                            ? timeLeft <= 3.0
                              ? '#ef4444'
                              : '#f59e0b'
                            : '#10b981',
                      boxShadow:
                        phase === 'BOARDING' || phase === 'CLOSING'
                          ? '0 0 10px rgba(245,158,11,0.75)'
                          : '0 0 8px rgba(16,185,129,0.5)',
                    }}
                  />
                  <span className="text-[10px] font-mono text-zinc-400">
                    {phase === 'BOARDING' ? '戸開' : '戸閉'}
                  </span>
                </div>
              </div>
            </div>
          </footer>
        </div>
      )}

      {/* ==================== SCREEN 3A: GAME OVER ==================== */}
      {screen === 'GAME_OVER' && (
        <main className="flex-1 flex flex-col items-center justify-center px-4 sm:px-8 py-6 sm:py-10 relative overflow-hidden bg-[#080405]">
          <div
            className="absolute inset-0 pointer-events-none"
            aria-hidden="true"
            style={{
              background:
                'radial-gradient(circle at 35% 35%, rgba(127,29,29,0.25) 0%, rgba(10,4,5,0.96) 65%, #040203 100%)',
            }}
          />

          <div className="relative z-10 w-full max-w-5xl rounded-xl border border-red-900/75 bg-[#10080a] shadow-[0_24px_60px_rgba(0,0,0,0.9)] overflow-hidden">
            {/* Emergency Header Strip */}
            <div className="flex items-center justify-between gap-4 px-5 py-3 bg-[#170b0d] border-b border-red-950/90">
              <span className="text-xs font-mono tracking-widest text-red-400">
                EMERGENCY TERMINATION · 運転見合わせ
              </span>
              <span className="text-xs font-mono text-zinc-300 tabular-nums">
                到達 {stats.reachedStation}/{TOTAL_STATIONS}駅
              </span>
            </div>

            {/* 2-Column Split: Un-obscured Photorealistic Breach Graphic + Incident Report */}
            <div className="grid grid-cols-1 lg:grid-cols-12 items-stretch border-b border-red-950/80">
              {/* Left 7 cols: Photorealistic Game Over Key Art */}
              <div className="lg:col-span-7 relative min-h-[240px] sm:min-h-[340px] lg:min-h-[390px] bg-[#0a0405] border-b lg:border-b-0 lg:border-r border-red-950/80 overflow-hidden">
                {!bgFailed.gameOverKeyArt ? (
                  <img
                    src={ASSETS.gameOverKeyArt}
                    alt="電車のドアをこじ開けて侵入する感染者たち"
                    referrerPolicy="no-referrer"
                    onError={() => setBgFailed((prev) => ({ ...prev, gameOverKeyArt: true }))}
                    className="w-full h-full object-cover object-center lg:h-full"
                  />
                ) : (
                  <div
                    className="w-full h-full flex flex-col items-center justify-center p-8 text-center"
                    style={{
                      background:
                        'linear-gradient(135deg, #2a0a0e 0%, #110406 60%, #070203 100%)',
                    }}
                  >
                    <span className="text-sm font-semibold text-red-300">車両閉鎖失敗 ── 感染拡大</span>
                  </div>
                )}

                <div
                  className="absolute inset-x-0 bottom-0 pt-20 pb-5 px-5 sm:px-7 pointer-events-none"
                  style={{
                    background:
                      'linear-gradient(to top, rgba(10,3,4,0.94) 0%, rgba(10,3,4,0.62) 55%, rgba(10,3,4,0) 100%)',
                  }}
                >
                  <h2
                    className="text-3xl sm:text-4xl font-bold text-white drop-shadow-[0_2px_12px_rgba(0,0,0,0.95)]"
                    style={{
                      fontFamily: '"Shippori Mincho", "Yu Mincho", "Hiragino Mincho ProN", serif',
                      textWrap: 'balance',
                    }}
                  >
                    運行不能 ── 終電陥落
                  </h2>
                </div>
              </div>

              {/* Right 5 cols: Failure Reason & Actions */}
              <div className="lg:col-span-5 p-5 sm:p-7 flex flex-col justify-between gap-6 bg-[#11080a]">
                <div className="space-y-4">
                  <div className="text-xs font-mono tracking-wider text-red-400">事故発生報告書</div>
                  <div className="bg-red-950/55 border border-red-800/70 rounded-lg p-4 text-red-100 text-sm sm:text-base leading-relaxed">
                    {stats.gameOverReason}
                  </div>
                  <p className="text-xs text-zinc-400 leading-relaxed">
                    扉を閉める一瞬の遅れ、あるいは誤乗が車内全域の崩壊を招いた。直ちに再乗務して判断を見直せ。
                  </p>
                </div>

                <div className="space-y-2.5">
                  <button
                    type="button"
                    onClick={startGame}
                    className="w-full py-3.5 px-6 text-white font-bold rounded-lg border border-red-500/60 transition-colors cursor-pointer whitespace-nowrap"
                    style={{
                      background: 'linear-gradient(180deg, #dc2626 0%, #881313 100%)',
                      boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.22), 0 6px 18px rgba(127,29,29,0.45)',
                    }}
                  >
                    もう一度乗務する
                  </button>

                  <div className="grid grid-cols-2 gap-2.5">
                    <a
                      href={gameOverXShareUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="py-3 px-4 bg-black hover:bg-zinc-900 text-white text-sm font-semibold rounded-lg border border-zinc-700 transition-colors inline-flex items-center justify-center gap-2 whitespace-nowrap"
                    >
                      <svg viewBox="0 0 24 24" className="w-4 h-4 fill-current shrink-0" aria-hidden="true">
                        <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
                      </svg>
                      <span>Xでシェア</span>
                    </a>
                    <button
                      type="button"
                      onClick={() => setScreen('TITLE')}
                      className="py-3 px-4 bg-zinc-900 hover:bg-zinc-800 text-zinc-200 text-sm font-medium rounded-lg border border-zinc-700 transition-colors cursor-pointer whitespace-nowrap"
                    >
                      タイトルへ戻る
                    </button>
                  </div>
                </div>
              </div>
            </div>

            {/* Full-Width 4-Column Tabular Telemetry Strip below the Hero Split */}
            <div className="grid grid-cols-2 sm:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-red-950/70 bg-[#0b0506]">
              <div className="p-4 text-center">
                <div className="text-xs text-zinc-400 mb-1">到達駅</div>
                <div className="text-xl font-mono font-bold text-white tabular-nums">
                  {stats.reachedStation}/{TOTAL_STATIONS}駅
                </div>
              </div>
              <div className="p-4 text-center">
                <div className="text-xs text-zinc-400 mb-1">救出乗客</div>
                <div className="text-xl font-mono font-bold text-emerald-400 tabular-nums">
                  {stats.rescued}名
                </div>
              </div>
              <div className="p-4 text-center">
                <div className="text-xs text-zinc-400 mb-1">見送り</div>
                <div className="text-xl font-mono font-bold text-zinc-300 tabular-nums">
                  {stats.missed}名
                </div>
              </div>
              <div className="p-4 text-center">
                <div className="text-xs text-zinc-400 mb-1">危機一髪</div>
                <div className="text-xl font-mono font-bold text-amber-400 tabular-nums">
                  {stats.closeCalls}回
                </div>
              </div>
            </div>
          </div>
        </main>
      )}

      {/* ==================== SCREEN 3B: VICTORY RESULT ==================== */}
      {screen === 'VICTORY' && (
        <main className="flex-1 flex flex-col items-center justify-center px-4 sm:px-8 py-6 sm:py-10 relative overflow-hidden bg-[#040908]">
          <div
            className="absolute inset-0 pointer-events-none"
            aria-hidden="true"
            style={{
              background:
                'radial-gradient(circle at 35% 35%, rgba(16,185,129,0.16) 0%, rgba(6,13,11,0.96) 65%, #030606 100%)',
            }}
          />

          <div className="relative z-10 w-full max-w-5xl rounded-xl border border-emerald-800/70 bg-[#091210] shadow-[0_24px_60px_rgba(0,0,0,0.9)] overflow-hidden">
            {/* Terminal Arrival Header Strip */}
            <div className="flex items-center justify-between gap-4 px-5 py-3 bg-[#0d1916] border-b border-emerald-950/90">
              <span className="text-xs font-mono tracking-widest text-emerald-400">
                TERMINAL ARRIVAL · 運行完了報告書
              </span>
              <span className="text-xs font-mono text-zinc-200 tabular-nums">
                完走 {TOTAL_STATIONS}/{TOTAL_STATIONS}駅
              </span>
            </div>

            {/* 2-Column Split: Un-obscured Photorealistic Sanctuary Arrival + Rank & Share Panel */}
            <div className="grid grid-cols-1 lg:grid-cols-12 items-stretch border-b border-emerald-950/80">
              {/* Left 7 cols: Photorealistic Sanctuary Arrival Key Art */}
              <div className="lg:col-span-7 relative min-h-[250px] sm:min-h-[350px] lg:min-h-[410px] bg-[#060d0b] border-b lg:border-b-0 lg:border-r border-emerald-950/80 overflow-hidden">
                {!bgFailed.victoryKeyArt ? (
                  <img
                    src={ASSETS.victoryKeyArt}
                    alt="明るい桜ヶ丘避難区ホームへ降り立つ生存者たち"
                    referrerPolicy="no-referrer"
                    onError={() => setBgFailed((prev) => ({ ...prev, victoryKeyArt: true }))}
                    className="w-full h-full object-cover object-center lg:h-full"
                  />
                ) : (
                  <div
                    className="w-full h-full flex flex-col items-center justify-center p-8 text-center"
                    style={{
                      background:
                        'linear-gradient(135deg, #06382b 0%, #071915 60%, #040a09 100%)',
                    }}
                  >
                    <span className="text-sm font-semibold text-emerald-300">桜ヶ丘避難区 到着</span>
                  </div>
                )}

                {/* Railway Inspection Rank Stamp overlaid cleanly at top-right of visual */}
                <div className="absolute top-4 right-4 border-2 border-amber-400/90 bg-[#080d0c]/88 backdrop-blur-xs rounded-md px-3.5 py-2 text-center shadow-lg">
                  <div className="text-[10px] font-mono text-amber-300 tracking-wider">乗務評価</div>
                  <div className="text-3xl font-mono font-extrabold text-amber-400 leading-none mt-0.5 tabular-nums">
                    {rankInfo.rank}
                  </div>
                </div>

                {/* Measured bottom scrim so the station & passengers stay vivid */}
                <div
                  className="absolute inset-x-0 bottom-0 pt-20 pb-5 px-5 sm:px-7 pointer-events-none"
                  style={{
                    background:
                      'linear-gradient(to top, rgba(4,10,9,0.94) 0%, rgba(4,10,9,0.58) 55%, rgba(4,10,9,0) 100%)',
                  }}
                >
                  <div className="text-xs font-mono text-emerald-300 mb-1">
                    終着 · 最終避難ゲート開放完了
                  </div>
                  <h2
                    className="text-3xl sm:text-4xl font-bold text-white drop-shadow-[0_2px_12px_rgba(0,0,0,0.95)]"
                    style={{
                      fontFamily: '"Shippori Mincho", "Yu Mincho", "Hiragino Mincho ProN", serif',
                      textWrap: 'balance',
                    }}
                  >
                    桜ヶ丘避難区 到着
                  </h2>
                </div>
              </div>

              {/* Right 5 cols: Rank Summary, Share & Replay Controls */}
              <div className="lg:col-span-5 p-5 sm:p-7 flex flex-col justify-between gap-5 bg-[#091210]">
                <div className="space-y-4">
                  <div>
                    <div className="text-lg font-bold text-emerald-300 mb-1.5">{rankInfo.title}</div>
                    <p className="text-sm text-zinc-300 leading-relaxed">{rankInfo.comment}</p>
                  </div>

                  {/* SNS Share Box with Direct X Share Button + Copy Button */}
                  <div className="bg-[#060c0a] border border-zinc-800 rounded-lg p-3.5">
                    <div className="flex flex-wrap items-center justify-between gap-2 mb-2.5">
                      <span className="text-xs font-medium text-zinc-400">運行結果をシェア</span>
                      <div className="flex items-center gap-2">
                        <a
                          href={victoryXShareUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="px-3 py-1.5 text-xs font-semibold bg-black hover:bg-zinc-900 text-white rounded border border-zinc-700 transition-colors inline-flex items-center gap-1.5 whitespace-nowrap"
                        >
                          <svg viewBox="0 0 24 24" className="w-3.5 h-3.5 fill-current shrink-0" aria-hidden="true">
                            <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
                          </svg>
                          <span>Xでシェア</span>
                        </a>
                        <button
                          type="button"
                          onClick={handleCopyShare}
                          className="px-3 py-1.5 text-xs font-semibold bg-zinc-800 hover:bg-zinc-700 text-white rounded border border-zinc-600 transition-colors cursor-pointer whitespace-nowrap"
                        >
                          {copied ? 'コピーしました！' : 'テキストコピー'}
                        </button>
                      </div>
                    </div>
                    <pre className="text-xs text-zinc-300 font-sans whitespace-pre-wrap leading-relaxed select-all">
                      {shareText}
                    </pre>
                  </div>
                </div>

                <div className="flex flex-col sm:flex-row gap-2.5">
                  <button
                    type="button"
                    onClick={startGame}
                    className="flex-1 py-3.5 px-5 text-white font-bold rounded-lg border border-emerald-500/60 transition-colors cursor-pointer whitespace-nowrap"
                    style={{
                      background: 'linear-gradient(180deg, #059669 0%, #065f46 100%)',
                      boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.22), 0 6px 18px rgba(6,95,70,0.45)',
                    }}
                  >
                    もう一度乗務する
                  </button>
                  <button
                    type="button"
                    onClick={() => setScreen('TITLE')}
                    className="py-3.5 px-4 bg-zinc-900 hover:bg-zinc-800 text-zinc-200 text-sm font-medium rounded-lg border border-zinc-700 transition-colors cursor-pointer whitespace-nowrap"
                  >
                    タイトルへ戻る
                  </button>
                </div>
              </div>
            </div>

            {/* Full-Width 4-Column Tabular Telemetry Strip below the Hero Split */}
            <div className="grid grid-cols-2 sm:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-emerald-950/70 bg-[#060c0b]">
              <div className="p-4 text-center">
                <div className="text-xs text-zinc-400 mb-1">救出した乗客</div>
                <div className="text-xl font-mono font-bold text-emerald-400 tabular-nums">
                  {stats.rescued}名
                </div>
              </div>
              <div className="p-4 text-center">
                <div className="text-xs text-zinc-400 mb-1">見送った人数</div>
                <div className="text-xl font-mono font-bold text-zinc-200 tabular-nums">
                  {stats.missed}名
                </div>
              </div>
              <div className="p-4 text-center">
                <div className="text-xs text-zinc-400 mb-1">車内治安</div>
                <div className="text-xl font-mono font-bold text-sky-400 tabular-nums">
                  {stats.cabinOrder}%
                </div>
              </div>
              <div className="p-4 text-center">
                <div className="text-xs text-zinc-400 mb-1">危機一髪遮断</div>
                <div className="text-xl font-mono font-bold text-amber-400 tabular-nums">
                  {stats.closeCalls}回
                </div>
              </div>
            </div>
          </div>
        </main>
      )}
    </div>
  );
}
