import React, { useEffect, useRef } from 'react';
import {
  Hand,
  Maximize2,
  MousePointerClick,
  Scissors,
} from 'lucide-react';
import {
  PointerInput,
  SquishySimulation,
  TouchPoint,
} from '../engine/SquishySimulation';
import { computeStageScale, renderSquishyScene } from '../engine/SquishyRenderer';
import { clamp, lerp } from '../engine/math';
import { SimulationStats, ToolMode } from '../types/squishy';

interface SquishyStageProps {
  simRef: React.MutableRefObject<SquishySimulation>;
  tool: ToolMode;
  onToolChange: (tool: ToolMode) => void;
  onStatsUpdate: (stats: SimulationStats) => void;
  onUnlockAudio: () => void;
  crackPercent: number;
}

const TOOL_ITEMS: {
  id: ToolMode;
  label: string;
  shortLabel: string;
  hint: string;
  icon: React.ReactNode;
}[] = [
  {
    id: 'knead',
    label: '指压揉捏',
    shortLabel: '揉捏',
    hint: '按住推揉，留下指印慢回弹',
    icon: <Hand className="w-3.5 h-3.5 sm:w-4 sm:h-4" />,
  },
  {
    id: 'poke',
    label: '猛戳碎壳',
    shortLabel: '猛戳',
    hint: '单点爆破，咔嚓蜘蛛网裂纹',
    icon: <MousePointerClick className="w-3.5 h-3.5 sm:w-4 sm:h-4" />,
  },
  {
    id: 'pinch',
    label: '双指挤扁',
    shortLabel: '挤扁',
    hint: '对向挤压，爆浆出渣超解压',
    icon: <Maximize2 className="w-3.5 h-3.5 sm:w-4 sm:h-4 rotate-45" />,
  },
  {
    id: 'peel',
    label: '撕壳拉扯',
    shortLabel: '撕壳',
    hint: '掀翻碎壳，拉扯柔软内芯',
    icon: <Scissors className="w-3.5 h-3.5 sm:w-4 sm:h-4" />,
  },
];

export const SquishyStage: React.FC<SquishyStageProps> = ({
  simRef,
  tool,
  onToolChange,
  onStatsUpdate,
  onUnlockAudio,
  crackPercent,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const toolRef = useRef<ToolMode>(tool);
  toolRef.current = tool;

  const inputRef = useRef<PointerInput>({
    active: false,
    x: 9999,
    y: 9999,
    dx: 0,
    dy: 0,
    tool,
    justPressed: false,
    justReleased: false,
    forceBoost: 0,
    tiltX: 0,
    tiltY: 0,
  });

  const activePointersRef = useRef<Map<number, TouchPoint & { pointerType: string }>>(new Map());
  const rightPinchActiveRef = useRef(false);
  const queuedTapRef = useRef(false);
  const touchHoldBoostRef = useRef(false);
  const neutralTiltRef = useRef<{ beta: number; gamma: number } | null>(null);

  // Failsafe: release stuck pointers if mouse is released outside canvas, window blurs, or capture is lost
  useEffect(() => {
    const forceReleaseAll = () => {
      if (activePointersRef.current.size === 0 && !inputRef.current.active) return;
      activePointersRef.current.clear();
      inputRef.current.active = false;
      inputRef.current.justReleased = true;
      inputRef.current.touches = undefined;
      rightPinchActiveRef.current = false;
      touchHoldBoostRef.current = false;
      queuedTapRef.current = false;
    };

    const onWindowPointerEnd = (e: PointerEvent) => {
      if (e.pointerType !== 'touch' && e.buttons === 0) {
        for (const [id, ptr] of activePointersRef.current.entries()) {
          if (ptr.pointerType !== 'touch') {
            activePointersRef.current.delete(id);
          }
        }
      } else {
        activePointersRef.current.delete(e.pointerId);
      }

      if (activePointersRef.current.size === 0 && inputRef.current.active) {
        inputRef.current.active = false;
        inputRef.current.justReleased = true;
        inputRef.current.touches = undefined;
        rightPinchActiveRef.current = false;
        touchHoldBoostRef.current = false;
      }
    };

    const onWindowMouseUp = (e: MouseEvent) => {
      if (e.buttons === 0) {
        for (const [id, ptr] of activePointersRef.current.entries()) {
          if (ptr.pointerType !== 'touch') {
            activePointersRef.current.delete(id);
          }
        }
        if (activePointersRef.current.size === 0 && inputRef.current.active) {
          inputRef.current.active = false;
          inputRef.current.justReleased = true;
          inputRef.current.touches = undefined;
          rightPinchActiveRef.current = false;
        }
      }
    };

    const onVisibility = () => {
      if (document.hidden) forceReleaseAll();
    };

    window.addEventListener('pointerup', onWindowPointerEnd);
    window.addEventListener('pointercancel', onWindowPointerEnd);
    window.addEventListener('mouseup', onWindowMouseUp);
    window.addEventListener('blur', forceReleaseAll);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('pointerup', onWindowPointerEnd);
      window.removeEventListener('pointercancel', onWindowPointerEnd);
      window.removeEventListener('mouseup', onWindowMouseUp);
      window.removeEventListener('blur', forceReleaseAll);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  // Subtle device tilt & shake physics on supported phones/tablets
  useEffect(() => {
    let lastShakeAt = 0;

    const onOrientation = (e: DeviceOrientationEvent) => {
      if (e.beta == null || e.gamma == null) return;
      if (!neutralTiltRef.current) {
        neutralTiltRef.current = { beta: e.beta, gamma: e.gamma };
      }
      const dGamma = e.gamma - neutralTiltRef.current.gamma;
      const dBeta = e.beta - neutralTiltRef.current.beta;
      const deadZone = 6;
      const targetX =
        Math.abs(dGamma) < deadZone
          ? 0
          : clamp((dGamma - Math.sign(dGamma) * deadZone) / 36, -0.9, 0.9);
      const targetY =
        Math.abs(dBeta) < deadZone
          ? 0
          : clamp((dBeta - Math.sign(dBeta) * deadZone) / 36, -0.9, 0.9);
      const nextX = lerp(inputRef.current.tiltX ?? 0, targetX, 0.22);
      const nextY = lerp(inputRef.current.tiltY ?? 0, targetY, 0.22);
      inputRef.current.tiltX = Math.abs(nextX) < 0.005 ? 0 : nextX;
      inputRef.current.tiltY = Math.abs(nextY) < 0.005 ? 0 : nextY;
    };

    const onMotion = (e: DeviceMotionEvent) => {
      const acc = e.acceleration ?? e.accelerationIncludingGravity;
      if (!acc) return;
      const mag = Math.hypot(acc.x ?? 0, acc.y ?? 0, acc.z ?? 0);
      const threshold = e.acceleration ? 16 : 24;
      const now = performance.now();
      if (mag > threshold && now - lastShakeAt > 360) {
        lastShakeAt = now;
        simRef.current.applyShakeImpulse(clamp((mag - threshold) / 14 + 0.65, 0.65, 1.8));
      }
    };

    window.addEventListener('deviceorientation', onOrientation);
    window.addEventListener('devicemotion', onMotion);
    return () => {
      window.removeEventListener('deviceorientation', onOrientation);
      window.removeEventListener('devicemotion', onMotion);
    };
  }, [simRef]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    const resize = () => {
      const rect = container.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.max(1, Math.floor(rect.width * dpr));
      canvas.height = Math.max(1, Math.floor(rect.height * dpr));
    };
    resize();

    const ro = new ResizeObserver(resize);
    ro.observe(container);

    let rafId = 0;
    let lastTs = performance.now();
    let statsTimer = 0;

    const tick = (now: number) => {
      const dt = Math.min((now - lastTs) / 1000, 0.05);
      lastTs = now;

      const effectiveTool = rightPinchActiveRef.current ? 'pinch' : toolRef.current;
      inputRef.current.tool = effectiveTool;

      // Build active multi-touch array when 2+ pointers are down
      if (activePointersRef.current.size >= 2) {
        inputRef.current.touches = Array.from(activePointersRef.current.values());
        inputRef.current.active = true;
      } else {
        inputRef.current.touches = undefined;
      }

      // On touch devices without mouse scroll wheel, steady hold gradually deepens finger force
      if (inputRef.current.active && touchHoldBoostRef.current) {
        inputRef.current.forceBoost = clamp(inputRef.current.forceBoost + dt * 0.68, 0, 0.85);
      }

      const wasQueuedTap = queuedTapRef.current && !inputRef.current.active;
      if (wasQueuedTap) {
        inputRef.current.active = true;
        inputRef.current.justPressed = true;
      }
      queuedTapRef.current = false;

      simRef.current.step(dt, inputRef.current);

      if (wasQueuedTap) {
        inputRef.current.active = false;
      }

      // Decay per-frame pointer & multi-touch velocity deltas
      inputRef.current.dx *= 0.25;
      inputRef.current.dy *= 0.25;
      inputRef.current.justPressed = false;
      inputRef.current.justReleased = false;
      for (const tp of activePointersRef.current.values()) {
        tp.dx *= 0.25;
        tp.dy *= 0.25;
        tp.justPressed = false;
      }
      if (!touchHoldBoostRef.current || !inputRef.current.active) {
        inputRef.current.forceBoost = Math.max(0, inputRef.current.forceBoost - dt * 1.4);
      }

      const ctx = canvas.getContext('2d');
      if (ctx) {
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const cssW = canvas.width / dpr;
        const cssH = canvas.height / dpr;
        ctx.save();
        ctx.scale(dpr, dpr);
        renderSquishyScene(ctx, cssW, cssH, simRef.current, inputRef.current, now / 1000);
        ctx.restore();
      }

      statsTimer += dt;
      if (statsTimer >= 0.08) {
        statsTimer = 0;
        onStatsUpdate(simRef.current.getStats());
      }

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);

    return () => {
      cancelAnimationFrame(rafId);
      ro.disconnect();
    };
  }, [simRef, onStatsUpdate]);

  const toSimCoords = (clientX: number, clientY: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    const scale = computeStageScale(rect.width, rect.height);
    return {
      x: (clientX - rect.left - rect.width * 0.5) / scale,
      y: (clientY - rect.top - rect.height * 0.5) / scale,
    };
  };

  const extractTouchPressure = (e: React.PointerEvent<HTMLCanvasElement>): number => {
    if (e.pressure > 0 && e.pressure !== 0.5) {
      return clamp(e.pressure, 0.2, 1);
    }
    const touchSpan = Math.max(e.width || 0, e.height || 0);
    if (touchSpan > 0) {
      return clamp((touchSpan - 12) / 36 + 0.38, 0.35, 0.95);
    }
    return 0.55;
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    onUnlockAudio();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore if capture fails
    }

    const pt = toSimCoords(e.clientX, e.clientY);
    const pressure = extractTouchPressure(e);
    const isTouch = e.pointerType === 'touch';
    touchHoldBoostRef.current = isTouch;

    // If a stray mouse pointer lingered without buttons pressed, purge it cleanly before adding
    if (e.pointerType !== 'touch') {
      for (const [id, ptr] of activePointersRef.current.entries()) {
        if (ptr.pointerType !== 'touch' && id !== e.pointerId) {
          activePointersRef.current.delete(id);
        }
      }
    }

    activePointersRef.current.set(e.pointerId, {
      id: e.pointerId,
      x: pt.x,
      y: pt.y,
      dx: 0,
      dy: 0,
      pressure,
      justPressed: true,
      pointerType: e.pointerType,
    });

    if (activePointersRef.current.size === 1) {
      rightPinchActiveRef.current = e.button === 2 || e.shiftKey;
      inputRef.current.active = true;
      inputRef.current.x = pt.x;
      inputRef.current.y = pt.y;
      inputRef.current.dx = 0;
      inputRef.current.dy = 0;
      inputRef.current.justPressed = true;
      inputRef.current.justReleased = false;
      if (isTouch) {
        inputRef.current.forceBoost = Math.max(inputRef.current.forceBoost, pressure * 0.35);
      }
      queuedTapRef.current = true;
    } else {
      // Multi-touch engaged: keep overall center updated cleanly
      queuedTapRef.current = false;
      inputRef.current.active = true;
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const pt = toSimCoords(e.clientX, e.clientY);
    const tracked = activePointersRef.current.get(e.pointerId);
    if (tracked) {
      tracked.dx = pt.x - tracked.x;
      tracked.dy = pt.y - tracked.y;
      tracked.x = pt.x;
      tracked.y = pt.y;
      tracked.pressure = extractTouchPressure(e);
    }

    if (activePointersRef.current.size <= 1) {
      if (inputRef.current.x < 9000) {
        inputRef.current.dx = pt.x - inputRef.current.x;
        inputRef.current.dy = pt.y - inputRef.current.y;
      }
      inputRef.current.x = pt.x;
      inputRef.current.y = pt.y;
      if (e.pointerType === 'mouse' && e.buttons === 0 && inputRef.current.active) {
        for (const [id, ptr] of activePointersRef.current.entries()) {
          if (ptr.pointerType !== 'touch') {
            activePointersRef.current.delete(id);
          }
        }
        if (activePointersRef.current.size === 0) {
          inputRef.current.active = false;
          inputRef.current.justReleased = true;
          rightPinchActiveRef.current = false;
        }
      }
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // ignore
    }

    if (e.pointerType !== 'touch' && e.buttons === 0) {
      for (const [id, ptr] of activePointersRef.current.entries()) {
        if (ptr.pointerType !== 'touch') {
          activePointersRef.current.delete(id);
        }
      }
    } else {
      activePointersRef.current.delete(e.pointerId);
    }

    if (activePointersRef.current.size === 0) {
      inputRef.current.active = false;
      inputRef.current.justReleased = true;
      inputRef.current.touches = undefined;
      rightPinchActiveRef.current = false;
      touchHoldBoostRef.current = false;
      if (e.pointerType === 'touch') {
        // Move ghost pad off-stage cleanly after finger lifts on mobile
        inputRef.current.x = 9999;
        inputRef.current.y = 9999;
      }
    } else {
      const remaining = Array.from(activePointersRef.current.values())[0];
      inputRef.current.x = remaining.x;
      inputRef.current.y = remaining.y;
      inputRef.current.dx = 0;
      inputRef.current.dy = 0;
    }
  };

  const handlePointerLeave = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.pointerType !== 'touch' && !inputRef.current.active) {
      inputRef.current.x = 9999;
      inputRef.current.y = 9999;
    }
  };

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    const boost = Math.min(1, Math.abs(e.deltaY) / 140);
    inputRef.current.forceBoost = Math.min(1, inputRef.current.forceBoost + boost * 0.65);
  };

  return (
    <div
      ref={containerRef}
      className="relative flex-1 w-full h-full min-h-[240px] lg:min-h-[380px] overflow-hidden rounded-2xl sm:rounded-3xl border border-[#E7D4C3]/70 shadow-inner"
    >
      <canvas
        ref={canvasRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onLostPointerCapture={handlePointerUp}
        onPointerLeave={handlePointerLeave}
        onWheel={handleWheel}
        onContextMenu={(e) => e.preventDefault()}
        className="w-full h-full block cursor-pointer touch-none"
      />

      {/* Gentle onboarding hint before first cracks */}
      {crackPercent === 0 && (
        <div className="pointer-events-none absolute top-3 sm:top-4 left-1/2 -translate-x-1/2 z-10 max-w-[92%]">
          <div className="studio-card px-3 sm:px-4 py-1 sm:py-1.5 rounded-full text-[11px] sm:text-sm font-medium text-[#5A3D35] flex items-center gap-1.5 whitespace-nowrap animate-pulse">
            <span>👇</span>
            <span className="sm:hidden">单指按压揉捏 · 双指同时捏合更解压</span>
            <span className="hidden sm:inline">按住揉捏或猛戳脆壳，听咔嚓碎裂与爆浆手感</span>
          </div>
        </div>
      )}

      {/* Floating Bottom Tool Dock */}
      <div className="absolute bottom-2.5 sm:bottom-4 left-1/2 -translate-x-1/2 z-10 flex flex-col items-center gap-1 max-w-[96%]">
        <div className="studio-card rounded-2xl p-1 sm:p-1.5 flex items-center gap-0.5 sm:gap-1.5">
          {TOOL_ITEMS.map((item) => {
            const active = tool === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  onUnlockAudio();
                  onToolChange(item.id);
                }}
                title={item.hint}
                className={`tactile-pill flex items-center justify-center gap-1 sm:gap-1.5 px-2.5 sm:px-3 py-2 rounded-xl text-[11px] sm:text-sm font-bold whitespace-nowrap min-h-[36px] ${
                  active
                    ? 'bg-[#4A332D] text-[#FFF9F2] shadow-md'
                    : 'text-[#6A4C44] hover:bg-[#F5E8DC]/70'
                }`}
              >
                {item.icon}
                <span className="sm:hidden">{item.shortLabel}</span>
                <span className="hidden sm:inline">{item.label}</span>
              </button>
            );
          })}
        </div>
        <div className="hidden lg:block text-[11px] font-medium text-[#7C6057]/85 bg-white/60 backdrop-blur-sm px-2.5 py-0.5 rounded-full">
          {TOOL_ITEMS.find((t) => t.id === tool)?.hint} · 右键或 Shift+拖拽可快捷双指挤扁
        </div>
      </div>
    </div>
  );
};
