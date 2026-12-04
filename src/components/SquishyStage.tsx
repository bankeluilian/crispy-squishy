import React, { useEffect, useRef } from 'react';
import {
  Hand,
  Maximize2,
  MousePointerClick,
  Scissors,
} from 'lucide-react';
import { PointerInput, SquishySimulation } from '../engine/SquishySimulation';
import { renderSquishyScene } from '../engine/SquishyRenderer';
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
  hint: string;
  icon: React.ReactNode;
}[] = [
  {
    id: 'knead',
    label: '指压揉捏',
    hint: '按住推揉，留下指印慢回弹',
    icon: <Hand className="w-4 h-4" />,
  },
  {
    id: 'poke',
    label: '猛戳碎壳',
    hint: '单点爆破，咔嚓蜘蛛网裂纹',
    icon: <MousePointerClick className="w-4 h-4" />,
  },
  {
    id: 'pinch',
    label: '双指挤扁',
    hint: '对向挤压，爆浆出渣超解压',
    icon: <Maximize2 className="w-4 h-4 rotate-45" />,
  },
  {
    id: 'peel',
    label: '撕壳拉扯',
    hint: '掀翻碎壳，拉扯柔软内芯',
    icon: <Scissors className="w-4 h-4" />,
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
  });

  const rightPinchActiveRef = useRef(false);
  const queuedTapRef = useRef(false);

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

      // Clear single-frame impulses
      inputRef.current.dx *= 0.25;
      inputRef.current.dy *= 0.25;
      inputRef.current.justPressed = false;
      inputRef.current.justReleased = false;
      inputRef.current.forceBoost = Math.max(0, inputRef.current.forceBoost - dt * 1.4);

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
    const scale = Math.min(rect.width / 640, rect.height / 530) || 1;
    return {
      x: (clientX - rect.left - rect.width * 0.5) / scale,
      y: (clientY - rect.top - rect.height * 0.5) / scale,
    };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    onUnlockAudio();
    e.currentTarget.setPointerCapture(e.pointerId);
    rightPinchActiveRef.current = e.button === 2 || e.shiftKey;

    const pt = toSimCoords(e.clientX, e.clientY);
    inputRef.current.active = true;
    inputRef.current.x = pt.x;
    inputRef.current.y = pt.y;
    inputRef.current.dx = 0;
    inputRef.current.dy = 0;
    inputRef.current.justPressed = true;
    inputRef.current.justReleased = false;
    queuedTapRef.current = true;
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const pt = toSimCoords(e.clientX, e.clientY);
    if (inputRef.current.x < 9000) {
      inputRef.current.dx = pt.x - inputRef.current.x;
      inputRef.current.dy = pt.y - inputRef.current.y;
    }
    inputRef.current.x = pt.x;
    inputRef.current.y = pt.y;
    if (e.buttons === 0 && inputRef.current.active) {
      inputRef.current.active = false;
      rightPinchActiveRef.current = false;
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    inputRef.current.active = false;
    inputRef.current.justReleased = true;
    rightPinchActiveRef.current = false;
  };

  const handlePointerLeave = () => {
    if (!inputRef.current.active) {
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
      className="relative flex-1 w-full h-full min-h-[250px] lg:min-h-[380px] overflow-hidden rounded-3xl border border-[#E7D4C3]/70 shadow-inner"
    >
      <canvas
        ref={canvasRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onPointerLeave={handlePointerLeave}
        onWheel={handleWheel}
        onContextMenu={(e) => e.preventDefault()}
        className="w-full h-full block cursor-pointer touch-none"
      />

      {/* Gentle onboarding hint before first cracks */}
      {crackPercent === 0 && (
        <div className="pointer-events-none absolute top-4 left-1/2 -translate-x-1/2 z-10">
          <div className="studio-card px-4 py-1.5 rounded-full text-xs sm:text-sm font-medium text-[#5A3D35] flex items-center gap-2 whitespace-nowrap animate-pulse">
            <span>👇</span>
            <span>按住揉捏或猛戳脆壳，听咔嚓碎裂与爆浆手感</span>
          </div>
        </div>
      )}

      {/* Floating Bottom Tool Dock */}
      <div className="absolute bottom-4 left-1/2 -translate-x-1/2 z-10 flex flex-col items-center gap-1.5 max-w-[95%]">
        <div className="studio-card rounded-2xl p-1.5 flex items-center gap-1 sm:gap-1.5">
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
                className={`tactile-pill flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs sm:text-sm font-semibold whitespace-nowrap ${
                  active
                    ? 'bg-[#4A332D] text-[#FFF9F2] shadow-md'
                    : 'text-[#6A4C44] hover:bg-[#F5E8DC]/70'
                }`}
              >
                {item.icon}
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>
        <div className="hidden sm:block text-[11px] font-medium text-[#7C6057]/85 bg-white/60 backdrop-blur-sm px-2.5 py-0.5 rounded-full">
          {TOOL_ITEMS.find((t) => t.id === tool)?.hint} · 右键或 Shift+拖拽可快捷双指挤扁
        </div>
      </div>
    </div>
  );
};
