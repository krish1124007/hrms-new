import { type ReactElement } from 'react';
import { MapPin } from 'lucide-react';
import type { AttendanceArea, LocationPoint } from '@/lib/attendance.api';
import { distanceText, locationText, mapsHref } from '@/lib/attendance-report';

/**
 * Where a check-in / check-out happened — shared by the records list and the
 * employee attendance report.
 */

/**
 * "Head Office · 40 m" — the office area a punch fell inside, else the
 * employee's own field site, else the nearest office area (resolved
 * server-side). Raw coordinates alone don't tell an admin where somebody was.
 */
export function AreaLine({ area }: { area?: AttendanceArea | null }): ReactElement | null {
  if (!area) return null;
  const near = distanceText(area.distance);
  return (
    <div className="flex items-center gap-1 text-[11px] leading-tight">
      <span className={area.inside ? 'text-success' : 'text-amber-600'}>
        {area.inside ? '● ' : '○ '}
        {area.name}
      </span>
      <span className="text-muted-foreground">{area.inside ? `· within ${near}` : `· ${near} away`}</span>
    </div>
  );
}

/** One line: "In · <place>" as a maps link when coordinates exist. */
export function LocationLine({ prefix, loc }: { prefix: string; loc?: LocationPoint }): ReactElement {
  const text = locationText(loc);
  const href = mapsHref(loc);
  return (
    <div className="flex items-center gap-1 text-xs leading-tight">
      <span className="text-muted-foreground">{prefix}</span>
      {href ? (
        <a
          href={href}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-0.5 text-primary hover:underline"
          title={text}
        >
          <MapPin className="size-3" />
          <span className="max-w-[140px] truncate">{text}</span>
        </a>
      ) : (
        <span className="text-muted-foreground">{text}</span>
      )}
    </div>
  );
}
