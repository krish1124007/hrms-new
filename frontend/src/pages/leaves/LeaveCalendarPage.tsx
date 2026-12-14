import { useState, type ReactElement } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { PageHeader } from '@/components/ui/page-header';
import { Button } from '@/components/ui/button';
import { Dialog, DialogBody, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useLeaveCalendar } from '@/hooks/use-leaves';
import { cn } from '@/lib/utils';
import { DEFAULT_WEEK_OFF_RULE, isWeekOff } from '@/lib/week-off';
import { useAttendanceConfig } from '@/hooks/use-attendance';
import { formatDate, todayIST, toISTDateKey } from '@/lib/format';
import { apiErrorMessage } from '@/lib/api-error';
import { addDaysToKey, dayKeyOf, monthBoundsIST, partsOfKey } from '@/lib/business-day';

/** The month shown: `{ year, month (1-12) }` on the IST calendar. */
function currentMonthIST(): { year: number; month: number } {
  const { year, month } = partsOfKey(todayIST());
  return { year, month };
}

/** One leave on one calendar day. */
interface DayLeave {
  name: string;
  code?: string;
  type: string;
  color: string;
  pending: boolean;
  startDate: string;
  endDate: string;
  days?: number;
}

export default function LeaveCalendarPage(): ReactElement {
  const [cursor, setCursor] = useState(currentMonthIST);
  // The day whose full list is open ("+N more", or a click on the day).
  const [openDay, setOpenDay] = useState<string | null>(null);
  const shift = (delta: number): void =>
    setCursor(({ year, month }) => {
      const m = year * 12 + (month - 1) + delta;
      return { year: Math.floor(m / 12), month: (m % 12) + 1 };
    });

  // The whole month in IST: from 00:00 IST on the 1st to the end of the last
  // day — the last day's leaves included.
  const bounds = monthBoundsIST(cursor.year, cursor.month);
  const { data, isLoading, error } = useLeaveCalendar(bounds.from.toISOString(), bounds.to.toISOString());

  const { data: configData } = useAttendanceConfig();
  const weekOffRule = configData?.data.weekOff ?? DEFAULT_WEEK_OFF_RULE;

  const daysInMonth = partsOfKey(bounds.lastKey).day;
  const firstDow = new Date(cursor.year, cursor.month - 1, 1).getDay();

  // Day key (IST `YYYY-MM-DD`) -> the leaves on it. Keys come from the IST day
  // of each stored date, so a leave never shows a day early or late.
  const byDay: Record<string, DayLeave[]> = {};
  (data?.data ?? []).forEach((r) => {
    const startKey = toISTDateKey(r.startDate);
    const endKey = toISTDateKey(r.endDate);
    let key = startKey > bounds.firstKey ? startKey : bounds.firstKey;
    const stop = endKey < bounds.lastKey ? endKey : bounds.lastKey;
    const emp = typeof r.employeeId === 'object' ? r.employeeId : null;
    const lt = typeof r.leaveTypeId === 'object' ? r.leaveTypeId : null;
    while (key <= stop) {
      byDay[key] ??= [];
      byDay[key].push({
        name: emp ? `${emp.firstName} ${emp.lastName}` : 'Employee',
        code: emp?.employeeId,
        type: lt?.name ?? 'Leave',
        color: lt?.color ?? '#3b82f6',
        pending: r.status === 'pending',
        startDate: r.startDate,
        endDate: r.endDate,
        days: r.days,
      });
      key = addDaysToKey(key, 1);
    }
  });

  const openList = openDay ? (byDay[openDay] ?? []) : [];

  const monthLabel = new Date(cursor.year, cursor.month - 1, 1).toLocaleString('en-IN', {
    month: 'long',
    year: 'numeric',
  });

  const cells: ReactElement[] = [];
  for (let i = 0; i < firstDow; i++) {
    cells.push(<div key={`pad-${i}`} className="aspect-square" />);
  }
  for (let d = 1; d <= daysInMonth; d++) {
    // A local Date of that calendar day only for its weekday (week-off rule).
    const date = new Date(cursor.year, cursor.month - 1, d);
    const key = dayKeyOf(cursor.year, cursor.month, d);
    const list = byDay[key] ?? [];
    const weekOff = isWeekOff(date, weekOffRule);
    cells.push(
      <div
        key={key}
        aria-label={`${d} ${monthLabel}${list.length ? `: ${list.length} on leave` : ''}`}
        className={cn(
          'flex aspect-square flex-col rounded-md border border-border p-1.5 text-xs',
          weekOff ? 'bg-muted/30' : 'bg-card',
          list.length > 0 && 'cursor-pointer hover:border-primary/50',
        )}
        // Any day with leave opens its full list, not only "+N more".
        onClick={list.length > 0 ? () => setOpenDay(key) : undefined}
      >
        <div className="font-medium text-foreground">{d}</div>
        <div className="mt-1 space-y-0.5 overflow-hidden">
          {list.slice(0, 3).map((l, i) => (
            <div
              key={i}
              className={cn(
                'truncate rounded px-1 py-0.5 text-[10px]',
                l.pending
                  ? 'border border-dashed bg-transparent'
                  : 'border border-transparent text-white',
              )}
              style={
                l.pending
                  ? { borderColor: l.color, color: l.color }
                  : { backgroundColor: l.color }
              }
              title={l.pending ? `${l.name} (pending)` : l.name}
            >
              {l.name}
            </div>
          ))}
          {list.length > 3 && (
            <button
              type="button"
              onClick={() => setOpenDay(key)}
              className="text-[10px] font-medium text-primary hover:underline"
              aria-label={`Show all ${list.length} on leave on ${d} ${monthLabel}`}
            >
              +{list.length - 3} more
            </button>
          )}
        </div>
      </div>,
    );
  }


  return (
    <div className="space-y-6">
      <PageHeader
        title="Leave Calendar"
        description="Team leave overview"
        breadcrumbs={[{ label: 'Home', to: '/dashboard' }, { label: 'Leaves' }, { label: 'Calendar' }]}
      />

      <div className="flex items-center justify-between">
        <h2 className="text-lg font-semibold text-foreground">{monthLabel}</h2>
        <div className="flex gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => shift(-1)}
            aria-label="Previous month"
          >
            <ChevronLeft className="size-4" />
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => setCursor(currentMonthIST())}
          >
            Today
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => shift(1)}
            aria-label="Next month"
          >
            <ChevronRight className="size-4" />
          </Button>
        </div>
      </div>

      <div className="rounded-lg border border-border bg-card p-4 shadow-card">
        <div className="mb-2 grid grid-cols-7 gap-1 text-center text-xs font-medium uppercase text-muted-foreground">
          {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d) => (
            <div key={d}>{d}</div>
          ))}
        </div>
        <div className="grid grid-cols-7 gap-1">{cells}</div>
        {isLoading && (
          <p className="mt-4 text-center text-sm text-muted-foreground">Loading…</p>
        )}
        {error && (
          <p className="mt-4 text-center text-sm text-destructive">
            Couldn't load leaves for this month: {apiErrorMessage(error)}
          </p>
        )}
      </div>

      <Dialog open={!!openDay} onClose={() => setOpenDay(null)} size="md">
        <DialogHeader>
          <DialogTitle>
            On leave · {openDay ? formatDate(openDay) : ''} ({openList.length})
          </DialogTitle>
        </DialogHeader>
        <DialogBody>
          <ul className="max-h-[60vh] divide-y divide-border overflow-y-auto">
            {openList.map((l, i) => (
              <li key={i} className="flex items-center gap-3 py-2.5 text-sm">
                <span className="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: l.color }} />
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium text-foreground">
                    {l.name}
                    {l.code && <span className="ml-2 font-mono text-xs text-muted-foreground">{l.code}</span>}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {l.type} ·{' '}
                    {toISTDateKey(l.startDate) === toISTDateKey(l.endDate)
                      ? formatDate(l.startDate)
                      : `${formatDate(l.startDate)} → ${formatDate(l.endDate)}`}
                    {l.days != null && ` · ${l.days} day${l.days === 1 ? '' : 's'}`}
                  </p>
                </div>
                <span
                  className={cn(
                    'shrink-0 rounded-full px-2 py-0.5 text-xs font-medium',
                    l.pending ? 'bg-amber-500/15 text-amber-600' : 'bg-success/15 text-success',
                  )}
                >
                  {l.pending ? 'Pending' : 'Approved'}
                </span>
              </li>
            ))}
          </ul>
        </DialogBody>
      </Dialog>
    </div>
  );
}
