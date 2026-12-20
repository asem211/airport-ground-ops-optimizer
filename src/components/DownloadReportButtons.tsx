import { Download, FileJson } from 'lucide-react';
import type { ComparisonReport } from '../core/types';

interface DownloadReportButtonsProps {
  report: ComparisonReport | null | undefined;
  compact?: boolean;
}

function triggerDownload(content: string, mimeType: string, filename: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function sanitizeFilenamePart(raw: string): string {
  return (raw || 'airport').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 24) || 'report';
}

export function DownloadReportButtons({ report, compact = false }: DownloadReportButtonsProps) {
  if (!report) return null;

  const code = sanitizeFilenamePart(report.summary.airportCode);
  const datePart = sanitizeFilenamePart(report.summary.date);
  const baseName = `aeroturn_actual_vs_sim_${code}_${datePart}`;

  const cls = compact
    ? 'inline-flex items-center gap-1 px-2 py-1 text-xs font-medium rounded border border-[#10B981]/50 bg-[#0F1115] hover:bg-[#1E232D] text-[#10B981] whitespace-nowrap'
    : 'inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded border border-[#10B981]/50 bg-[#161920] hover:bg-[#1E232D] text-[#10B981] whitespace-nowrap';

  const jsonCls = compact
    ? 'inline-flex items-center gap-1 px-2 py-1 text-xs font-medium rounded border border-[#262B36] bg-[#0F1115] hover:bg-[#1E232D] text-[#D1D5DB] whitespace-nowrap'
    : 'inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded border border-[#262B36] bg-[#161920] hover:bg-[#1E232D] text-[#D1D5DB] whitespace-nowrap';

  return (
    <div className="inline-flex items-center gap-1.5">
      <button
        type="button"
        data-testid="download-report-csv"
        onClick={() => triggerDownload(report.csvReport, 'text/csv;charset=utf-8', `${baseName}.csv`)}
        className={cls}
      >
        <Download className="w-3.5 h-3.5" />
        <span>{compact ? 'CSV' : 'Download CSV'}</span>
      </button>
      <button
        type="button"
        data-testid="download-report-json"
        onClick={() => triggerDownload(report.jsonReport, 'application/json;charset=utf-8', `${baseName}.json`)}
        className={jsonCls}
      >
        <FileJson className="w-3.5 h-3.5" />
        <span>{compact ? 'JSON' : 'Download JSON'}</span>
      </button>
    </div>
  );
}
