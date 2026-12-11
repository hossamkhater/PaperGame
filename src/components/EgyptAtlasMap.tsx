import { useMemo } from 'react';
import type {
  Adm1FeatureCollection,
  GeoJsonGeometry,
  GovernorateEntry,
} from '../content/packs/types';
import type { ProgressState } from '../core/storage/progressStore';

export interface EgyptAtlasMapProps {
  adm1: Adm1FeatureCollection;
  governorates: readonly GovernorateEntry[];
  progress: ProgressState;
  selectedGovId: string | null;
  onSelectGovernorate: (govId: string) => void;
}

const COS_27_DEG = Math.cos((27 * Math.PI) / 180);
const SVG_WIDTH = 620;
const SVG_HEIGHT = 560;
const SVG_PADDING = 22;

interface ProjectedGovernorate {
  id: string;
  nameAr: string;
  pathD: string;
  labelX: number;
  labelY: number;
}

function extractPolygons(geometry: GeoJsonGeometry): [number, number][][][] {
  return geometry.type === 'Polygon'
    ? [geometry.coordinates]
    : geometry.coordinates;
}

function buildProjectedFeatures(
  adm1: Adm1FeatureCollection,
): ProjectedGovernorate[] {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;

  for (const feature of adm1.features) {
    for (const poly of extractPolygons(feature.geometry)) {
      for (const ring of poly) {
        for (const [lng, lat] of ring) {
          const px = lng * COS_27_DEG;
          const py = -lat;
          if (px < minX) minX = px;
          if (px > maxX) maxX = px;
          if (py < minY) minY = py;
          if (py > maxY) maxY = py;
        }
      }
    }
  }

  const spanX = Math.max(maxX - minX, 1e-6);
  const spanY = Math.max(maxY - minY, 1e-6);
  const availW = SVG_WIDTH - SVG_PADDING * 2;
  const availH = SVG_HEIGHT - SVG_PADDING * 2;
  const scale = Math.min(availW / spanX, availH / spanY);
  const offsetX = (SVG_WIDTH - spanX * scale) * 0.5;
  const offsetY = (SVG_HEIGHT - spanY * scale) * 0.5;

  const projectPoint = (lng: number, lat: number): [number, number] => [
    offsetX + (lng * COS_27_DEG - minX) * scale,
    offsetY + (-lat - minY) * scale,
  ];

  return adm1.features.map((feature) => {
    const polys = extractPolygons(feature.geometry);
    const parts: string[] = [];

    let bestRingArea = -1;
    let bestCx = SVG_WIDTH * 0.5;
    let bestCy = SVG_HEIGHT * 0.5;

    for (const poly of polys) {
      for (let r = 0; r < poly.length; r++) {
        const ring = poly[r];
        if (ring.length < 3) continue;

        let sumX = 0;
        let sumY = 0;
        let minRx = Infinity;
        let maxRx = -Infinity;
        let minRy = Infinity;
        let maxRy = -Infinity;

        for (let i = 0; i < ring.length; i++) {
          const [sx, sy] = projectPoint(ring[i][0], ring[i][1]);
          parts.push(
            `${i === 0 ? 'M' : 'L'}${sx.toFixed(1)},${sy.toFixed(1)}`,
          );
          if (r === 0) {
            sumX += sx;
            sumY += sy;
            if (sx < minRx) minRx = sx;
            if (sx > maxRx) maxRx = sx;
            if (sy < minRy) minRy = sy;
            if (sy > maxRy) maxRy = sy;
          }
        }
        parts.push('Z');

        if (r === 0) {
          const approxArea = (maxRx - minRx) * (maxRy - minRy);
          if (approxArea > bestRingArea) {
            bestRingArea = approxArea;
            bestCx = sumX / ring.length;
            bestCy = sumY / ring.length;
          }
        }
      }
    }

    return {
      id: feature.properties.id,
      nameAr: feature.properties.name_ar,
      pathD: parts.join(' '),
      labelX: Number(bestCx.toFixed(1)),
      labelY: Number(bestCy.toFixed(1)),
    };
  });
}

type GovVisualStatus = 'completed' | 'unlocked' | 'locked';

export default function EgyptAtlasMap({
  adm1,
  governorates,
  progress,
  selectedGovId,
  onSelectGovernorate,
}: EgyptAtlasMapProps) {
  const projected = useMemo(() => buildProjectedFeatures(adm1), [adm1]);
  const unlockedSet = useMemo(
    () => new Set(progress.unlockedGovernorates),
    [progress.unlockedGovernorates],
  );
  const freePlay = progress.preferences.freePlay;

  const getStatus = (govId: string): GovVisualStatus => {
    if (progress.governorateStats[govId]?.completed) return 'completed';
    if (freePlay || unlockedSet.has(govId)) return 'unlocked';
    return 'locked';
  };

  // Sort quick-picker: unlocked & completed first (with القليوبية & القاهرة handy), then rest
  const quickPickerGovs = useMemo(() => {
    const rank = (govId: string): number => {
      if (govId === progress.homeGovId) return 0;
      const st = getStatus(govId);
      if (st === 'unlocked') return 1;
      if (st === 'completed') return 2;
      return 3;
    };
    return [...governorates].sort((a, b) => {
      const ra = rank(a.id);
      const rb = rank(b.id);
      if (ra !== rb) return ra - rb;
      return a.id.localeCompare(b.id);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [governorates, progress.homeGovId, progress.governorateStats, unlockedSet, freePlay]);

  return (
    <section
      data-testid="atlas-map"
      aria-label="خريطة محافظات مصر"
      className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[#CBE9FF]"
    >
      {/* Interactive SVG Atlas Canvas */}
      <div className="relative flex min-h-0 flex-1 items-center justify-center p-2 sm:p-4">
        <svg
          viewBox={`0 0 ${SVG_WIDTH} ${SVG_HEIGHT}`}
          className="h-full max-h-full w-full max-w-full drop-shadow-sm"
          role="img"
          aria-label="خريطة مصر التفاعلية — ٢٧ محافظة"
        >
          {/* Base polygons */}
          {projected.map((item) => {
            const status = getStatus(item.id);
            const isSelected = selectedGovId === item.id;

            let fill = '#E2E8F0';
            let stroke = '#94A3B8';
            if (status === 'completed') {
              fill = '#00D64B';
              stroke = '#1E3A5F';
            } else if (status === 'unlocked') {
              fill = '#007BFF';
              stroke = '#1E3A5F';
            }

            return (
              <g
                key={item.id}
                role="button"
                tabIndex={0}
                data-testid={`gov-path-${item.id}`}
                data-gov-status={status}
                aria-label={`${item.nameAr} — ${
                  status === 'completed'
                    ? 'مفتوحة ومكتملة'
                    : status === 'unlocked'
                      ? 'متاحة للفتح'
                      : 'مغلقة'
                }`}
                onClick={() => onSelectGovernorate(item.id)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onSelectGovernorate(item.id);
                  }
                }}
                className="cursor-pointer outline-none transition-opacity hover:opacity-90 focus:opacity-95"
              >
                <path
                  d={item.pathD}
                  fill={fill}
                  stroke={isSelected ? '#FFD600' : stroke}
                  strokeWidth={isSelected ? 4 : status === 'locked' ? 1.5 : 2}
                  strokeLinejoin="round"
                />
                {isSelected && (
                  <path
                    d={item.pathD}
                    fill="none"
                    stroke="#0F172A"
                    strokeWidth={1.6}
                    strokeLinejoin="round"
                    pointerEvents="none"
                  />
                )}
              </g>
            );
          })}

          {/* Gold Star Indicators on Completed Governorates + Home Badge */}
          {projected.map((item) => {
            const status = getStatus(item.id);
            const isHome = progress.homeGovId === item.id;
            if (status !== 'completed' && !isHome) return null;

            return (
              <g
                key={`${item.id}-badge`}
                transform={`translate(${item.labelX}, ${item.labelY})`}
                pointerEvents="none"
              >
                {status === 'completed' ? (
                  <text
                    textAnchor="middle"
                    dominantBaseline="central"
                    fontSize="16"
                    fontWeight="900"
                    fill="#FFD600"
                    stroke="#9A6700"
                    strokeWidth="2.5"
                    paintOrder="stroke"
                  >
                    ★
                  </text>
                ) : (
                  <circle
                    r="5.5"
                    fill="#FFD600"
                    stroke="#1E3A5F"
                    strokeWidth="2"
                  />
                )}
              </g>
            );
          })}
        </svg>

        {/* Compact Status Legend (bottom-start in RTL) */}
        <div
          dir="rtl"
          className="pointer-events-none absolute bottom-2 start-2 hidden items-center gap-3 rounded-2xl border-2 border-[#1E3A5F]/15 bg-white/95 px-3 py-1.5 text-xs font-bold text-slate-800 shadow-sm sm:flex"
        >
          <span className="flex items-center gap-1.5">
            <span className="h-3 w-3 rounded-sm bg-[#00D64B] border border-[#1E3A5F]" />
            مكتملة
          </span>
          <span className="flex items-center gap-1.5">
            <span className="h-3 w-3 rounded-sm bg-[#007BFF] border border-[#1E3A5F]" />
            متاحة
          </span>
          <span className="flex items-center gap-1.5">
            <span className="h-3 w-3 rounded-sm bg-[#E2E8F0] border border-[#94A3B8]" />
            مغلقة
          </span>
        </div>
      </div>

      {/* Compact Horizontal Touch-Friendly Governorate Quick-Picker */}
      <div
        dir="rtl"
        data-testid="governorate-quick-picker"
        className="shrink-0 border-t-2 border-[#1E3A5F]/15 bg-white px-2.5 py-2"
      >
        <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
          {quickPickerGovs.map((gov) => {
            const status = getStatus(gov.id);
            const isSelected = selectedGovId === gov.id;
            const isHome = progress.homeGovId === gov.id;

            let pillStyle =
              'border-[#94A3B8] bg-[#E2E8F0] text-slate-700 hover:bg-slate-200';
            if (status === 'completed') {
              pillStyle =
                'border-[#009E36] bg-[#00D64B] text-white hover:brightness-105';
            } else if (status === 'unlocked') {
              pillStyle =
                'border-[#0055B8] bg-[#007BFF] text-white hover:brightness-105';
            }

            return (
              <button
                key={gov.id}
                type="button"
                data-testid={`gov-pill-${gov.id}`}
                onClick={() => onSelectGovernorate(gov.id)}
                className={`flex min-h-[40px] shrink-0 items-center gap-1.5 rounded-xl border-2 px-3 py-1.5 text-xs font-black transition active:scale-95 ${pillStyle} ${
                  isSelected ? 'ring-2 ring-[#FFD600] ring-offset-1' : ''
                }`}
              >
                {status === 'completed' && (
                  <span className="text-[#FFD600]" aria-hidden="true">
                    ★
                  </span>
                )}
                {status === 'locked' && (
                  <span aria-hidden="true" className="text-[11px]">
                    🔒
                  </span>
                )}
                {isHome && (
                  <span aria-hidden="true" className="text-[11px]">
                    🏠
                  </span>
                )}
                <span>{gov.nameAr}</span>
              </button>
            );
          })}
        </div>
      </div>
    </section>
  );
}
