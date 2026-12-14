import { type ReactElement } from 'react';
import { Link } from 'react-router-dom';
import { CalendarRange, ListChecks } from 'lucide-react';
import { cn } from '@/lib/utils';

const TABS = [
  { key: 'records', label: 'Day records', to: '/attendance/records', icon: ListChecks },
  { key: 'summary', label: 'Employee-wise summary', to: '/attendance/summary', icon: CalendarRange },
] as const;

/**
 * Switch between the records list (one row per day) and the employee-wise
 * summary (one row per employee for a period). Separate routes, so each view
 * keeps its own URL and the browser's back button works.
 */
export function AttendanceReportTabs({ active }: { active: (typeof TABS)[number]['key'] }): ReactElement {
  return (
    <nav aria-label="Attendance views" className="inline-flex h-10 items-center rounded-lg bg-muted p-1 text-muted-foreground">
      {TABS.map((t) => (
        <Link
          key={t.key}
          to={t.to}
          aria-current={t.key === active ? 'page' : undefined}
          className={cn(
            'inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium transition-colors',
            t.key === active ? 'bg-background text-foreground shadow-sm' : 'hover:text-foreground',
          )}
        >
          <t.icon className="size-4" />
          {t.label}
        </Link>
      ))}
    </nav>
  );
}
