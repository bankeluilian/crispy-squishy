import { AudioMaterialProfile } from '../types/squishy';

export class SquishyAudioEngine {
  private ctx: AudioContext | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private masterGain: GainNode | null = null;
  private muted = false;
  private volume = 0.78;
  private lastCrackTime = 0;

  isMuted(): boolean {
    return this.muted;
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(
        muted ? 0 : this.volume,
        this.ctx.currentTime,
        0.02
      );
    }
  }

  setVolume(vol: number): void {
    this.volume = Math.max(0, Math.min(1, vol));
    if (this.masterGain && this.ctx && !this.muted) {
      this.masterGain.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.02);
    }
  }

  unlock(): void {
    try {
      if (!this.ctx) {
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext: typeof AudioContext })
            .webkitAudioContext;
        if (!AudioCtx) return;
        this.ctx = new AudioCtx();
        this.masterGain = this.ctx.createGain();
        this.masterGain.gain.value = this.muted ? 0 : this.volume;
        this.masterGain.connect(this.ctx.destination);
        this.noiseBuffer = this.createPinkWhiteNoiseBuffer(this.ctx);
      }
      if (this.ctx.state === 'suspended') {
        void this.ctx.resume();
        // Silent 1-sample unlock impulse required by iOS Safari WebKit
        const silentBuf = this.ctx.createBuffer(1, 1, 22050);
        const src = this.ctx.createBufferSource();
        src.buffer = silentBuf;
        src.connect(this.ctx.destination);
        src.start(0);
      }
    } catch {
      // Ignore audio failures in unsupported environments
    }
  }

  private createPinkWhiteNoiseBuffer(ctx: AudioContext): AudioBuffer {
    const length = ctx.sampleRate * 1.2;
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    for (let i = 0; i < length; i++) {
      const white = Math.random() * 2 - 1;
      b0 = 0.99765 * b0 + white * 0.099046;
      b1 = 0.963 * b1 + white * 0.2965164;
      b2 = 0.57 * b2 + white * 1.0526913;
      const pink = (b0 + b1 + b2 + white * 0.1848) * 0.22;
      data[i] = white * 0.52 + pink * 0.48;
    }
    return buffer;
  }

  playCrack(
    intensity: number,
    profile: AudioMaterialProfile,
    pitchShift = 1,
    shardCount = 1
  ): void {
    if (this.muted) return;
    this.unlock();
    if (!this.ctx || !this.masterGain || !this.noiseBuffer) return;

    const now = this.ctx.currentTime;
    if (now - this.lastCrackTime < 0.018) return;
    this.lastCrackTime = now;

    const bursts = Math.min(4, Math.max(1, Math.round(shardCount * 0.75 + 1)));
    for (let i = 0; i < bursts; i++) {
      const offset = i === 0 ? 0 : 0.008 + Math.random() * 0.028 * i;
      const gainScale = intensity * (i === 0 ? 1 : 0.52 + Math.random() * 0.3);
      this.triggerSingleCrackBurst(now + offset, gainScale, profile, pitchShift);
    }
  }

  private triggerSingleCrackBurst(
    startTime: number,
    intensity: number,
    profile: AudioMaterialProfile,
    pitchShift: number
  ): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer) return;

    let freqLow = 1800;
    let freqHigh = 4200;
    let q = 2.4;
    let duration = 0.026;
    let bodyToneStart = 520;

    if (profile === 'crystal-sugar') {
      freqLow = 3200;
      freqHigh = 6400;
      q = 3.6;
      duration = 0.019;
      bodyToneStart = 960;
    } else if (profile === 'chocolate') {
      freqLow = 1350;
      freqHigh = 3100;
      q = 2.0;
      duration = 0.028;
      bodyToneStart = 440;
    } else if (profile === 'cookie-crust') {
      freqLow = 950;
      freqHigh = 2500;
      q = 1.4;
      duration = 0.042;
      bodyToneStart = 320;
    } else if (profile === 'pastel-wax') {
      freqLow = 2100;
      freqHigh = 4500;
      q = 3.0;
      duration = 0.022;
      bodyToneStart = 640;
    }

    const centerFreq =
      (freqLow + Math.random() * (freqHigh - freqLow)) * pitchShift;

    // 1. Crisp filtered noise crackle
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.playbackRate.value = (0.88 + Math.random() * 0.28) * pitchShift;

    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(centerFreq, startTime);
    bp.Q.value = q;

    const hp = this.ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.setValueAtTime(600, startTime);

    const env = this.ctx.createGain();
    const peak = Math.min(0.65, 0.24 + intensity * 0.36);
    env.gain.setValueAtTime(0.0001, startTime);
    env.gain.linearRampToValueAtTime(peak, startTime + 0.0018);
    env.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

    src.connect(bp);
    bp.connect(hp);
    hp.connect(env);
    env.connect(this.masterGain);

    const offset = Math.random() * 0.6;
    src.start(startTime, offset, duration + 0.02);

    // 2. Crisp short snap transient + warm low-mid body resonance
    const osc = this.ctx.createOscillator();
    osc.type = 'triangle';
    const f0 = bodyToneStart * pitchShift * (0.9 + Math.random() * 0.24);
    osc.frequency.setValueAtTime(f0, startTime);
    osc.frequency.exponentialRampToValueAtTime(95, startTime + 0.017);

    const oscEnv = this.ctx.createGain();
    oscEnv.gain.setValueAtTime(0.0001, startTime);
    oscEnv.gain.linearRampToValueAtTime(peak * 0.36, startTime + 0.0012);
    oscEnv.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.019);

    osc.connect(oscEnv);
    oscEnv.connect(this.masterGain);
    osc.start(startTime);
    osc.stop(startTime + 0.022);

    // 3. Subtle warm chest/mat thump for heavier shells (chocolate / cookie)
    if (profile === 'chocolate' || profile === 'cookie-crust') {
      const thud = this.ctx.createOscillator();
      thud.type = 'sine';
      thud.frequency.setValueAtTime(145 / pitchShift, startTime);
      thud.frequency.exponentialRampToValueAtTime(58, startTime + 0.032);

      const tEnv = this.ctx.createGain();
      tEnv.gain.setValueAtTime(0.0001, startTime);
      tEnv.gain.linearRampToValueAtTime(peak * 0.2, startTime + 0.002);
      tEnv.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.035);

      thud.connect(tEnv);
      tEnv.connect(this.masterGain);
      thud.start(startTime);
      thud.stop(startTime + 0.04);
    }
  }

  playSquish(speed: number, depth: number, hasOoze: boolean): void {
    if (this.muted) return;
    this.unlock();
    if (!this.ctx || !this.masterGain || !this.noiseBuffer) return;

    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const lp = this.ctx.createBiquadFilter();
    lp.type = 'bandpass';
    lp.frequency.setValueAtTime(320 + speed * 380, now);
    lp.Q.value = 1.6;

    const gain = this.ctx.createGain();
    const amp = Math.min(0.12, 0.025 + speed * depth * 0.075);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(amp, now + 0.025);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.095);

    src.connect(lp);
    lp.connect(gain);
    gain.connect(this.masterGain);
    src.start(now, Math.random() * 0.5, 0.11);

    if (hasOoze && Math.random() < 0.35) {
      const pop = this.ctx.createOscillator();
      pop.type = 'sine';
      pop.frequency.setValueAtTime(260 + Math.random() * 90, now);
      pop.frequency.exponentialRampToValueAtTime(580, now + 0.032);

      const pEnv = this.ctx.createGain();
      pEnv.gain.setValueAtTime(0.0001, now);
      pEnv.gain.linearRampToValueAtTime(0.035, now + 0.006);
      pEnv.gain.exponentialRampToValueAtTime(0.0001, now + 0.038);

      pop.connect(pEnv);
      pEnv.connect(this.masterGain);
      pop.start(now);
      pop.stop(now + 0.042);
    }
  }

  playRelease(coreFeel: 'slow-foam' | 'bouncy-jelly' | 'lava-goo', depth = 0.6): void {
    if (this.muted) return;
    if (!this.ctx || !this.masterGain || !this.noiseBuffer) return;

    const now = this.ctx.currentTime;
    const power = Math.max(0.25, Math.min(1, depth));

    if (coreFeel === 'bouncy-jelly') {
      // Elastic double-boing rebound inspired by jelly squishies
      const base = 185;
      const osc1 = this.ctx.createOscillator();
      osc1.type = 'sine';
      osc1.frequency.setValueAtTime(base * 0.72, now);
      osc1.frequency.exponentialRampToValueAtTime(base * 1.48, now + 0.09);

      const g1 = this.ctx.createGain();
      g1.gain.setValueAtTime(0.0001, now);
      g1.gain.linearRampToValueAtTime(0.11 * power, now + 0.012);
      g1.gain.exponentialRampToValueAtTime(0.0001, now + 0.11);

      osc1.connect(g1);
      g1.connect(this.masterGain);
      osc1.start(now);
      osc1.stop(now + 0.12);

      const osc2 = this.ctx.createOscillator();
      osc2.type = 'sine';
      osc2.frequency.setValueAtTime(base * 1.25, now + 0.075);
      osc2.frequency.exponentialRampToValueAtTime(base * 0.78, now + 0.17);

      const g2 = this.ctx.createGain();
      g2.gain.setValueAtTime(0.0001, now + 0.075);
      g2.gain.linearRampToValueAtTime(0.055 * power, now + 0.09);
      g2.gain.exponentialRampToValueAtTime(0.0001, now + 0.18);

      osc2.connect(g2);
      g2.connect(this.masterGain);
      osc2.start(now + 0.075);
      osc2.stop(now + 0.19);
    } else if (coreFeel === 'slow-foam') {
      // Soft rising porous air puff as memory foam slowly rebounds
      const src = this.ctx.createBufferSource();
      src.buffer = this.noiseBuffer;

      const bp = this.ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.Q.value = 0.8;
      bp.frequency.setValueAtTime(420, now);
      bp.frequency.exponentialRampToValueAtTime(980, now + 0.21);

      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.0001, now);
      g.gain.linearRampToValueAtTime(0.075 * power, now + 0.045);
      g.gain.exponentialRampToValueAtTime(0.0001, now + 0.22);

      src.connect(bp);
      bp.connect(g);
      g.connect(this.masterGain);
      src.start(now, Math.random() * 0.4, 0.24);
    }
  }

  playCrumbLand(intensity: number, profile: AudioMaterialProfile): void {
    if (this.muted) return;
    if (!this.ctx || !this.masterGain || !this.noiseBuffer) return;

    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value =
      profile === 'crystal-sugar' ? 4800 : profile === 'cookie-crust' ? 2400 : 3500;
    bp.Q.value = 3.2;

    const env = this.ctx.createGain();
    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(0.045 * intensity, now + 0.0015);
    env.gain.exponentialRampToValueAtTime(0.0001, now + 0.015);

    src.connect(bp);
    bp.connect(env);
    env.connect(this.masterGain);
    src.start(now, Math.random() * 0.5, 0.02);
  }

  playFreezeRecoat(): void {
    if (this.muted) return;
    this.unlock();
    if (!this.ctx || !this.masterGain || !this.noiseBuffer) return;

    const now = this.ctx.currentTime;
    // Frost airy sweep
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const hp = this.ctx.createBiquadFilter();
    hp.type = 'bandpass';
    hp.frequency.setValueAtTime(2200, now);
    hp.frequency.exponentialRampToValueAtTime(5600, now + 0.25);
    hp.Q.value = 1.8;

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.11, now + 0.06);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.28);

    src.connect(hp);
    hp.connect(gain);
    gain.connect(this.masterGain);
    src.start(now, 0, 0.3);

    // Delicate ice crystal chimes
    const notes = [1046.5, 1318.5, 1567.98];
    notes.forEach((freq, idx) => {
      if (!this.ctx || !this.masterGain) return;
      const t = now + idx * 0.045;
      const osc = this.ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, t);

      const oEnv = this.ctx.createGain();
      oEnv.gain.setValueAtTime(0.0001, t);
      oEnv.gain.linearRampToValueAtTime(0.045, t + 0.008);
      oEnv.gain.exponentialRampToValueAtTime(0.0001, t + 0.16);

      osc.connect(oEnv);
      oEnv.connect(this.masterGain);
      osc.start(t);
      osc.stop(t + 0.18);
    });
  }
}
