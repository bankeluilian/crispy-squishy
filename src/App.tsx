import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Eraser,
  Layers,
  Snowflake,
  Sparkles,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { SquishyAudioEngine } from './audio/SquishyAudioEngine';
import { PresetSwatch } from './components/PresetSwatch';
import { SquishyStage } from './components/SquishyStage';
import {
  CORE_FEEL_PARAMS,
  SHELL_THICKNESS_PARAMS,
  SQUISHY_PRESETS,
} from './data/presets';
import { SquishySimulation } from './engine/SquishySimulation';
import {
  CoreFeel,
  ShellThickness,
  SimulationStats,
  SquishySeries,
  ToolMode,
} from './types/squishy';

const INITIAL_PRESET = SQUISHY_PRESETS[0];

export function App() {
  const [presetId, setPresetId] = useState<string>(INITIAL_PRESET.id);
  const [seriesFilter, setSeriesFilter] = useState<'all' | SquishySeries>('all');
  const [tool, setTool] = useState<ToolMode>('knead');
  const [thickness, setThickness] = useState<ShellThickness>(
    INITIAL_PRESET.defaultThickness
  );
  const [coreFeel, setCoreFeel] = useState<CoreFeel>(INITIAL_PRESET.defaultCoreFeel);
  const [muted, setMuted] = useState(false);

  const audioRef = useRef<SquishyAudioEngine | null>(null);
  if (!audioRef.current) {
    audioRef.current = new SquishyAudioEngine();
  }

  const simRef = useRef<SquishySimulation | null>(null);
  if (!simRef.current) {
    simRef.current = new SquishySimulation(
      INITIAL_PRESET,
      INITIAL_PRESET.defaultThickness,
      INITIAL_PRESET.defaultCoreFeel
    );
  }

  const [stats, setStats] = useState<SimulationStats>(() =>
    simRef.current!.getStats()
  );

  const lastHapticAtRef = useRef(0);
  const triggerHaptic = useCallback((pattern: number | number[]) => {
    if (typeof navigator === 'undefined' || !('vibrate' in navigator)) return;
    const now = performance.now();
    if (now - lastHapticAtRef.current < 22) return;
    lastHapticAtRef.current = now;
    try {
      navigator.vibrate?.(pattern);
    } catch {
      // ignore unsupported browsers
    }
  }, []);

  // Wire audio & haptic callbacks once
  useEffect(() => {
    const audio = audioRef.current!;
    const sim = simRef.current!;
    sim.setCallbacks({
      onCrack: (evt) => {
        audio.playCrack(
          evt.intensity,
          evt.profile,
          evt.pitchShift,
          evt.shardCount
        );
        if (evt.detached || evt.shardCount >= 2) {
          triggerHaptic([12, 16, 8]);
        } else {
          triggerHaptic(6);
        }
      },
      onSquishSound: (speed, depth, hasOoze) => {
        audio.playSquish(speed, depth, hasOoze);
      },
      onCrumbLand: (intensity, profile) => {
        audio.playCrumbLand(intensity, profile);
      },
      onRelease: (feel, depth) => {
        audio.playRelease(feel, depth);
      },
    });
  }, [triggerHaptic]);

  const currentPreset = useMemo(
    () => SQUISHY_PRESETS.find((p) => p.id === presetId) ?? SQUISHY_PRESETS[0],
    [presetId]
  );

  const filteredPresets = useMemo(() => {
    if (seriesFilter === 'all') return SQUISHY_PRESETS;
    return SQUISHY_PRESETS.filter((p) => p.series === seriesFilter);
  }, [seriesFilter]);

  const handleUnlockAudio = useCallback(() => {
    audioRef.current?.unlock();
  }, []);

  const handleSelectPreset = useCallback(
    (id: string) => {
      const next = SQUISHY_PRESETS.find((p) => p.id === id);
      if (!next || !simRef.current) return;
      audioRef.current?.unlock();
      simRef.current.setPreset(next);
      setPresetId(next.id);
      setThickness(next.defaultThickness);
      setCoreFeel(next.defaultCoreFeel);
      setStats(simRef.current.getStats());
      audioRef.current?.playFreezeRecoat();
      triggerHaptic(8);
    },
    [triggerHaptic]
  );

  const handleThicknessChange = useCallback(
    (next: ShellThickness) => {
      if (!simRef.current) return;
      audioRef.current?.unlock();
      setThickness(next);
      simRef.current.setThickness(next);
      setStats(simRef.current.getStats());
      audioRef.current?.playFreezeRecoat();
      triggerHaptic(7);
    },
    [triggerHaptic]
  );

  const handleCoreFeelChange = useCallback(
    (next: CoreFeel) => {
      if (!simRef.current) return;
      setCoreFeel(next);
      simRef.current.setCoreFeel(next);
      triggerHaptic(5);
    },
    [triggerHaptic]
  );

  const handleRecoat = useCallback(() => {
    if (!simRef.current) return;
    audioRef.current?.unlock();
    simRef.current.recoatShell(false);
    setStats(simRef.current.getStats());
    audioRef.current?.playFreezeRecoat();
    triggerHaptic([6, 20, 10]);
  }, [triggerHaptic]);

  const handleSweepCrumbs = useCallback(() => {
    if (!simRef.current) return;
    simRef.current.sweepCrumbs();
    setStats(simRef.current.getStats());
    triggerHaptic(6);
  }, [triggerHaptic]);

  const handleToggleMute = useCallback(() => {
    const nextMuted = !muted;
    setMuted(nextMuted);
    audioRef.current?.setMuted(nextMuted);
    if (!nextMuted) audioRef.current?.unlock();
  }, [muted]);

  // Keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === '1') setTool('knead');
      else if (e.key === '2') setTool('poke');
      else if (e.key === '3') setTool('pinch');
      else if (e.key === '4') setTool('peel');
      else if (e.key === 'r' || e.key === 'R') handleRecoat();
      else if (e.key === 'c' || e.key === 'C') handleSweepCrumbs();
      else if (e.key === 'm' || e.key === 'M') handleToggleMute();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleRecoat, handleSweepCrumbs, handleToggleMute]);

  return (
    <div className="h-[100dvh] w-screen flex flex-col bg-[#FFF6ED] text-[#4A332D] overflow-hidden pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]">
      {/* Top Studio Header */}
      <header className="shrink-0 px-3 sm:px-6 py-2 sm:py-2.5 border-b border-[#EAD9C8] bg-[#FFFDF9]/90 backdrop-blur-md flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 sm:gap-3 min-w-0">
          <div
            className="w-8 h-8 sm:w-9 sm:h-9 rounded-xl sm:rounded-2xl flex items-center justify-center shadow-sm border border-black/10 shrink-0"
            style={{
              background: `linear-gradient(135deg, ${currentPreset.shell.highlightColor}, ${currentPreset.shell.baseColor})`,
            }}
          >
            <Sparkles className="w-4 h-4 text-white drop-shadow" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h1 className="text-sm sm:text-lg font-extrabold tracking-tight truncate">
                咔嚓脆皮捏捏模拟器
              </h1>
              <span className="hidden md:inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-bold bg-[#F7EBE0] text-[#7D5A4F]">
                {currentPreset.tag}
              </span>
            </div>
            <p className="hidden sm:block text-xs text-[#8B6D65] truncate max-w-[340px] sm:max-w-[520px]">
              {currentPreset.subtitle}
            </p>
          </div>
        </div>

        {/* Live Telemetry & Quick Studio Actions */}
        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
          <div className="hidden xl:flex items-center gap-3 px-3 py-1.5 rounded-2xl bg-[#FAF0E6] border border-[#EAD8C7] text-xs font-semibold">
            <div className="flex items-center gap-1.5">
              <span className="text-[#8B6D65]">碎壳度</span>
              <span className="font-bold text-[#4A332D] tabular-nums">
                {stats.crackPercent}%
              </span>
            </div>
            <span className="w-px h-3.5 bg-[#DFCBB8]" />
            <div className="flex items-center gap-1.5">
              <span className="text-[#8B6D65]">掉渣</span>
              <span className="font-bold text-[#4A332D] tabular-nums">
                {stats.detachedCount}/{stats.totalShards}
              </span>
            </div>
            <span className="w-px h-3.5 bg-[#DFCBB8]" />
            <div className="flex items-center gap-1.5">
              <span className="text-[#8B6D65]">咔嚓数</span>
              <span className="font-bold text-[#D9534F] tabular-nums">
                {stats.crackEvents}
              </span>
            </div>
          </div>

          <button
            type="button"
            onClick={handleRecoat}
            title="重新浇注并冷冻一层完整脆壳 (快捷键 R)"
            className="tactile-pill flex items-center gap-1 px-2.5 sm:px-3 py-1.5 rounded-xl text-xs sm:text-sm font-bold bg-[#E6F4FE] text-[#1D6FA5] border border-[#BBDFF7] shadow-xs min-h-[36px]"
          >
            <Snowflake className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
            <span className="sm:hidden">冻脆皮</span>
            <span className="hidden sm:inline">重新冻脆皮</span>
          </button>

          <button
            type="button"
            onClick={handleSweepCrumbs}
            title="清扫桌面散落碎渣 (快捷键 C)"
            className="tactile-pill flex items-center gap-1 px-2.5 sm:px-3 py-1.5 rounded-xl text-xs sm:text-sm font-bold bg-[#FFF3E3] text-[#8B572A] border border-[#EBD1B3] shadow-xs min-h-[36px]"
          >
            <Eraser className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
            <span className="sm:hidden">扫渣</span>
            <span className="hidden sm:inline">扫碎渣</span>
          </button>

          <button
            type="button"
            onClick={handleToggleMute}
            title="开关 ASMR 合成音效 (快捷键 M)"
            className={`tactile-pill flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl text-xs sm:text-sm font-bold border shadow-xs min-h-[36px] ${
              muted
                ? 'bg-[#F5ECE5] text-[#8B6D65] border-[#DFCFC2]'
                : 'bg-[#4A332D] text-[#FFF9F2] border-[#4A332D]'
            }`}
          >
            {muted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
            <span className="hidden sm:inline">{muted ? '已静音' : 'ASMR开'}</span>
          </button>
        </div>
      </header>

      {/* Main Studio Workspace */}
      <main className="flex-1 min-h-0 flex flex-col lg:flex-row gap-2 sm:gap-3 p-2 sm:p-4 overflow-hidden">
        {/* Interactive Canvas Stage */}
        <section className="flex-1 min-h-0 flex flex-col overflow-hidden">
          <SquishyStage
            simRef={simRef as React.MutableRefObject<SquishySimulation>}
            tool={tool}
            onToolChange={setTool}
            onStatsUpdate={setStats}
            onUnlockAudio={handleUnlockAudio}
            crackPercent={stats.crackPercent}
          />
        </section>

        {/* Mobile Thumb-Zone Bottom Control Deck (< lg) */}
        <section className="lg:hidden shrink-0 flex flex-col gap-1.5">
          {/* Strip 1: Telemetry & Series Tabs */}
          <div className="studio-card rounded-2xl px-3 py-1.5 flex items-center justify-between gap-2 text-[11px] font-semibold">
            <div className="flex items-center gap-2.5 overflow-x-auto no-scrollbar">
              <span className="whitespace-nowrap">
                <span className="text-[#8B6D65] mr-0.5">碎壳</span>
                <strong className="tabular-nums">{stats.crackPercent}%</strong>
              </span>
              <span className="whitespace-nowrap">
                <span className="text-[#8B6D65] mr-0.5">掉渣</span>
                <strong className="tabular-nums">
                  {stats.detachedCount}/{stats.totalShards}
                </strong>
              </span>
              <span className="whitespace-nowrap">
                <span className="text-[#8B6D65] mr-0.5">咔嚓</span>
                <strong className="text-[#D9534F] tabular-nums">{stats.crackEvents}</strong>
              </span>
              {currentPreset.core.oozeColor && (
                <span className="whitespace-nowrap">
                  <span className="text-[#8B6D65] mr-0.5">爆浆</span>
                  <strong className="text-[#D97706] tabular-nums">{stats.oozeAmount}%</strong>
                </span>
              )}
            </div>

            <div className="flex items-center gap-0.5 bg-[#F5EAE0] p-0.5 rounded-lg shrink-0">
              {(
                [
                  { id: 'all', label: '全部' },
                  { id: 'dessert', label: '甜品' },
                  { id: 'wax-jelly', label: '彩蜡' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setSeriesFilter(tab.id)}
                  className={`px-2 py-0.5 rounded-md text-[11px] font-bold ${
                    seriesFilter === tab.id
                      ? 'bg-white text-[#4A332D] shadow-xs'
                      : 'text-[#8B6D65]'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          {/* Strip 2: Horizontal Swipeable Preset Shelf */}
          <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar snap-x px-0.5">
            {filteredPresets.map((p) => {
              const selected = p.id === presetId;
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => handleSelectPreset(p.id)}
                  className={`tactile-pill snap-start shrink-0 flex items-center gap-2 py-1.5 px-2.5 rounded-2xl border text-left min-w-[148px] ${
                    selected
                      ? 'bg-[#FFF5EB] border-[#4A332D] shadow-sm'
                      : 'bg-white/85 border-[#E9D8C8]'
                  }`}
                >
                  <PresetSwatch preset={p} />
                  <div className="min-w-0">
                    <div className="text-xs font-extrabold whitespace-nowrap">{p.name}</div>
                    <div className="text-[10px] text-[#8B6D65] whitespace-nowrap">
                      {p.series === 'dessert' ? '甜品脆壳' : '彩蜡果冻'}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>

          {/* Strip 3: Compact Shell Thickness & Core Feel Chips */}
          <div className="studio-card rounded-2xl p-2 flex flex-col gap-1.5">
            <div className="grid grid-cols-3 gap-1">
              {(['thin', 'medium', 'thick'] as ShellThickness[]).map((t) => {
                const cfg = SHELL_THICKNESS_PARAMS[t];
                const active = thickness === t;
                return (
                  <button
                    key={t}
                    type="button"
                    onClick={() => handleThicknessChange(t)}
                    className={`tactile-pill py-1.5 px-1.5 rounded-xl text-[11px] font-bold border min-h-[32px] ${
                      active
                        ? 'bg-[#4A332D] text-white border-[#4A332D]'
                        : 'bg-white/85 text-[#6A4C44] border-[#E8D7C7]'
                    }`}
                  >
                    {cfg.label}
                  </button>
                );
              })}
            </div>
            <div className="grid grid-cols-3 gap-1">
              {(['slow-foam', 'bouncy-jelly', 'lava-goo'] as CoreFeel[]).map((f) => {
                const cfg = CORE_FEEL_PARAMS[f];
                const active = coreFeel === f;
                return (
                  <button
                    key={f}
                    type="button"
                    onClick={() => handleCoreFeelChange(f)}
                    className={`tactile-pill py-1.5 px-1.5 rounded-xl text-[11px] font-bold border min-h-[32px] ${
                      active
                        ? 'bg-[#FFF0E0] text-[#4A332D] border-[#4A332D]'
                        : 'bg-white/85 text-[#6A4C44] border-[#E8D7C7]'
                    }`}
                  >
                    {cfg.label}
                  </button>
                );
              })}
            </div>
          </div>
        </section>

        {/* Desktop Right Side Studio Panel (lg+) */}
        <aside className="hidden lg:flex lg:w-[332px] xl:w-[350px] shrink-0 flex-col gap-2.5 overflow-y-auto pr-0.5">
          {/* Compact Telemetry Strip for lg (< xl) */}
          <div className="xl:hidden studio-card rounded-2xl px-3.5 py-2 flex items-center justify-between text-xs font-semibold">
            <div>
              <span className="text-[#8B6D65] mr-1">碎壳</span>
              <span className="font-extrabold tabular-nums">{stats.crackPercent}%</span>
            </div>
            <div>
              <span className="text-[#8B6D65] mr-1">掉渣</span>
              <span className="font-extrabold tabular-nums">
                {stats.detachedCount}/{stats.totalShards}
              </span>
            </div>
            <div>
              <span className="text-[#8B6D65] mr-1">咔嚓</span>
              <span className="font-extrabold text-[#D9534F] tabular-nums">
                {stats.crackEvents}
              </span>
            </div>
            {currentPreset.core.oozeColor && (
              <div>
                <span className="text-[#8B6D65] mr-1">爆浆</span>
                <span className="font-extrabold text-[#D97706] tabular-nums">
                  {stats.oozeAmount}%
                </span>
              </div>
            )}
          </div>

          {/* Preset Shelf */}
          <div className="studio-card rounded-3xl p-3 flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-sm font-extrabold">
                <Layers className="w-4 h-4 text-[#8B6D65]" />
                <span>脆皮捏捏款型</span>
              </div>
              <div className="flex items-center gap-1 bg-[#F5EAE0] p-0.5 rounded-xl text-[11px] font-bold">
                {(
                  [
                    { id: 'all', label: '全部' },
                    { id: 'dessert', label: '甜品' },
                    { id: 'wax-jelly', label: '彩蜡' },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setSeriesFilter(tab.id)}
                    className={`px-2 py-1 rounded-lg ${
                      seriesFilter === tab.id
                        ? 'bg-white text-[#4A332D] shadow-xs'
                        : 'text-[#8B6D65] hover:text-[#4A332D]'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 gap-1.5">
              {filteredPresets.map((p) => {
                const selected = p.id === presetId;
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => handleSelectPreset(p.id)}
                    className={`tactile-pill w-full text-left py-1.5 px-2 rounded-2xl border flex items-center gap-2.5 ${
                      selected
                        ? 'bg-[#FFF5EB] border-[#4A332D] ring-2 ring-[#4A332D]/10 shadow-sm'
                        : 'bg-white/75 border-[#E9D8C8] hover:bg-white'
                    }`}
                  >
                    <PresetSwatch preset={p} />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-1">
                        <span className="text-[13px] font-extrabold truncate">
                          {p.name}
                        </span>
                        {selected && (
                          <span className="shrink-0 text-[10px] font-bold px-1.5 py-0.5 rounded-md bg-[#4A332D] text-white">
                            捏捏中
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-[#8B6D65] truncate">
                        {p.tag}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Physical Feel Controls */}
          <div className="studio-card rounded-3xl p-3 flex flex-col gap-2.5">
            <div>
              <div className="flex items-center justify-between mb-1">
                <span className="text-xs font-extrabold text-[#5D423A]">
                  脆壳厚度（更换会重新裹壳）
                </span>
              </div>
              <div className="grid grid-cols-3 gap-1.5">
                {(['thin', 'medium', 'thick'] as ShellThickness[]).map((t) => {
                  const cfg = SHELL_THICKNESS_PARAMS[t];
                  const active = thickness === t;
                  return (
                    <button
                      key={t}
                      type="button"
                      onClick={() => handleThicknessChange(t)}
                      className={`tactile-pill py-1.5 px-2 rounded-xl text-xs font-bold border ${
                        active
                          ? 'bg-[#4A332D] text-white border-[#4A332D]'
                          : 'bg-white/80 text-[#6A4C44] border-[#E8D7C7] hover:bg-white'
                      }`}
                    >
                      {cfg.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <span className="text-xs font-extrabold text-[#5D423A]">
                  内芯回弹手感（实时生效）
                </span>
              </div>
              <div className="grid grid-cols-3 gap-1.5">
                {(['slow-foam', 'bouncy-jelly', 'lava-goo'] as CoreFeel[]).map(
                  (f) => {
                    const cfg = CORE_FEEL_PARAMS[f];
                    const active = coreFeel === f;
                    return (
                      <button
                        key={f}
                        type="button"
                        onClick={() => handleCoreFeelChange(f)}
                        title={cfg.desc}
                        className={`tactile-pill flex flex-col items-center justify-center px-1.5 py-1.5 rounded-xl text-center border ${
                          active
                            ? 'bg-[#4A332D] text-white border-[#4A332D]'
                            : 'bg-white/80 border-[#E8D7C7] text-[#6A4C44] hover:bg-white'
                        }`}
                      >
                        <span className="text-[11px] font-extrabold leading-tight">
                          {cfg.label}
                        </span>
                        <span className="text-[10px] opacity-80 leading-tight mt-0.5 truncate max-w-full">
                          {f === 'slow-foam'
                            ? '指印慢回'
                            : f === 'bouncy-jelly'
                            ? '高弹晃动'
                            : '软糯爆汁'}
                        </span>
                      </button>
                    );
                  }
                )}
              </div>
            </div>

            <div className="rounded-2xl bg-[#F9EFE6] border border-[#ECDACA] px-2.5 py-1.5 text-[11px] text-[#7D5E55] leading-snug">
              <strong className="text-[#4A332D]">手感技巧：</strong>
              滚轮加深力度；<kbd className="px-1 bg-white rounded border border-[#DEC9B5]">Shift</kbd> 或右键拖动可双指挤扁！
            </div>
          </div>
        </aside>
      </main>
    </div>
  );
}

export default App;
