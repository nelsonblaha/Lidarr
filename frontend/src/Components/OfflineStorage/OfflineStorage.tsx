import React, { useCallback, useEffect, useRef, useState } from 'react';
import FieldSet from 'Components/FieldSet';
import Button from 'Components/Link/Button';
import styles from './OfflineStorage.css';

type Props = { app: 'sonarr' | 'radarr' | 'lidarr'; itemId: number; externalId: string };
type Unit = { kind: string; title: string; season?: string; album?: string };
type Item = { id: string; title: string; unit: Unit; bytes: number; available: boolean; reason: string };
type Receipt = { receipt_id: string; unit: Unit; disk: string; bytes: number; verified_at: number };
type Selection = { operation: 'archive' | 'restore'; id: string; label: string };
type Job = { request_id: string; state: string; stage?: string; reason?: string; disk?: string };
type Queue = { request_id: string; operation: string; unit: Unit; cancel_requested: boolean };
type View = {
  schema: string; source: { app: string; id: number; external_id: string };
  revision: string; csrf_token: string; catalog_stale: boolean; ready: boolean; reason: string;
  items: Item[]; receipts: Receipt[]; requests: Queue[]; jobs: Job[];
  source_status: { available?: boolean; reason?: string };
};
const terminal = new Set(['complete', 'stored', 'restored', 'cancelled']);
const base = 'https://backups.blaha.io';

function label(unit: Unit) {
  return unit.season || unit.album || unit.title;
}

function size(bytes: number) {
  return bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GiB` : `${Math.ceil(bytes / 1024 ** 2)} MiB`;
}

function StoragePanel({ app, itemId, externalId }: Props) {
  const [view, setView] = useState<View | null>(null);
  const [error, setError] = useState('');
  const [login, setLogin] = useState(false);
  const [busy, setBusy] = useState(false);
  const [selection, setSelection] = useState<Selection | null>(null);
  const serial = useRef(0);
  const mounted = useRef(true);
  const active = useRef<AbortController | null>(null);
  const url = `${base}/api/arr/${app}/items/${itemId}`;
  const query = `?external_id=${encodeURIComponent(externalId)}`;

  const request = useCallback(async (operation?: string, body?: object, current?: View) => {
    const turn = ++serial.current;
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    const timeout = window.setTimeout(() => controller.abort(), 15000);
    try {
      const response = await fetch(`${url}${operation ? `/${operation}` : ''}${query}`, {
        method: operation ? 'POST' : 'GET', credentials: 'include', redirect: 'error', cache: 'no-store',
        signal: controller.signal,
        headers: operation && current ? {
          'Content-Type': 'application/json', 'X-CSRF-Token': current.csrf_token, 'If-Match': current.revision
        } : {},
        body: operation ? JSON.stringify(body) : undefined
      });
      if (!mounted.current || turn !== serial.current) { return; }
      setLogin(response.status === 401);
      if (!response.ok) {
        const text = response.status === 401 ? 'Sign in to manage offline storage.' :
          response.status === 409 ? 'The queue changed. Refresh before retrying.' :
            response.status === 422 ? 'This selection is no longer available. Refresh before retrying.' :
              'Offline storage is unavailable. Your saved requests are retained.';
        throw new Error(text);
      }
      const data: View = await response.json();
      if (!mounted.current || turn !== serial.current) { return; }
      if (data.schema !== 'offline-arr-view/1' || data.source?.app !== app ||
          data.source?.id !== itemId || data.source?.external_id !== externalId ||
          !Array.isArray(data.items) || !Array.isArray(data.receipts) ||
          !Array.isArray(data.requests) || !Array.isArray(data.jobs)) {
        throw new Error('Offline storage returned an invalid response.');
      }
      setView(data);
      setError('');
      if (operation) { setSelection(null); }
    } catch (cause) {
      if (mounted.current && turn === serial.current) {
        setError(cause instanceof Error && cause.name !== 'AbortError' ? cause.message : 'Offline storage did not respond. Refresh to check your request.');
      }
    } finally {
      window.clearTimeout(timeout);
    }
  }, [app, itemId, externalId, url, query]);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; ++serial.current; active.current?.abort(); };
  }, []);

  useEffect(() => {
    if (busy) { return; }
    request();
    const timer = window.setInterval(() => request(), 20000);
    return () => window.clearInterval(timer);
  }, [busy, request]);

  async function send(operation: string, body: object) {
    if (!view || busy) { return; }
    setBusy(true);
    await request(operation, body, view);
    if (mounted.current) { setBusy(false); }
  }

  const jobs = new Map(view?.jobs.map((job) => [job.request_id, job]) || []);
  const pending = view?.requests.filter((row) => !terminal.has(jobs.get(row.request_id)?.state || 'queued')) || [];
  const disabled = busy || !!error;

  return (
    <FieldSet legend="Offline disk storage">
      <div className={styles.panel}>
        <p>Store a verified copy on a backup disk, or bring a stored copy back to Plex storage.</p>
        <Button isDisabled={busy} onPress={() => request()}>Refresh storage status</Button>
        {error ? <p role="alert">{error}</p> : null}
        {login ? <p><a href="https://blaha.io" target="_blank" rel="noopener noreferrer">Sign in to blaha.io</a>, then refresh this panel.</p> : null}
        {!view && !error ? <p role="status">Loading offline storage…</p> : null}
        {view ? <>
          {!view.ready ? <p role="status">{view.reason || 'Requests can be queued; the transfer service is not ready yet.'}</p> : null}
          {view.catalog_stale ? <p>Online inventory is being refreshed. Existing disk copies remain listed below.</p> : null}
          {view.items.length === 0 ? <p>{view.source_status?.reason || 'No complete online unit is currently available to store.'}</p> : null}
          <ul className={styles.rows}>
            {view.items.map((item) => <li key={item.id}>
              <span>{label(item.unit)} · {size(item.bytes)}</span>
              <Button isDisabled={disabled || view.catalog_stale || !item.available || pending.some((q) => q.operation === 'archive' && label(q.unit) === label(item.unit))}
                onPress={() => setSelection({ operation: 'archive', id: item.id, label: label(item.unit) })}>Store on a disk</Button>
              {!item.available ? <span>{item.reason}</span> : null}
            </li>)}
          </ul>
          {view.receipts.length ? <h4>Verified disk copies</h4> : null}
          <ul className={styles.rows}>
            {view.receipts.map((receipt) => <li key={receipt.receipt_id}>
              <span>{label(receipt.unit)} · {receipt.disk} · {size(receipt.bytes)} · verified {new Date(receipt.verified_at * 1000).toLocaleDateString()}</span>
              <Button isDisabled={disabled} onPress={() => setSelection({ operation: 'restore', id: receipt.receipt_id, label: `${label(receipt.unit)} from ${receipt.disk}` })}>Restore to Plex storage</Button>
            </li>)}
          </ul>
          {pending.length ? <h4>Transfer requests</h4> : null}
          <ul className={styles.rows} aria-live="polite">
            {pending.map((row) => {
              const job = jobs.get(row.request_id);
              return <li key={row.request_id}>
                <span>{label(row.unit)} · {row.operation === 'archive' ? 'Store' : 'Restore'} · {row.cancel_requested ? 'Cancellation requested' : job?.reason || job?.stage || job?.state || 'Queued behind higher-priority backups'}</span>
                <Button isDisabled={disabled || row.cancel_requested} onPress={() => send('cancel', { request_id: row.request_id })}>Cancel request</Button>
              </li>;
            })}
          </ul>
          {selection ? <div className={styles.review} role="group" aria-label="Review storage request">
            <p>{selection.operation === 'archive' ? `Store ${selection.label} on an offline disk? The current online copy stays in place.` : `Restore ${selection.label}? Existing different files will be preserved.`}</p>
            <p>The faults dashboard will request any disk change that is needed.</p>
            <Button isDisabled={disabled} onPress={() => send(selection.operation, selection.operation === 'archive' ? { item_id: selection.id } : { receipt_id: selection.id })}>Confirm {selection.operation === 'archive' ? 'storage' : 'restore'}</Button>
            <Button isDisabled={busy} onPress={() => setSelection(null)}>Back</Button>
          </div> : null}
        </> : null}
      </div>
    </FieldSet>
  );
}

export default function OfflineStorage(props: Props) {
  return <StoragePanel key={`${props.app}:${props.itemId}:${props.externalId}`} {...props} />;
}
