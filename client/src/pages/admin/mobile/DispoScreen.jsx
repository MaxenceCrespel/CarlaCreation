import { useEffect, useMemo, useState } from 'react';
import { apiFetch } from '../../../api/client';
import { useConfirm } from '../../../context/ConfirmContext';
import { useToast } from '../../../context/ToastContext';
import { Badge, Chips, ErrorText, Loading, Switch, TopBar } from './ui';
import { capitalize, DAY_SHORT, formatDayLong, MONTH_SHORT, parseDate, STATUS_TONE, toMinutes, todayStr } from './helpers';
import { STATUS_LABELS } from '../reservationUtils';

const MAX_RANGES = 6;
let keySeq = 0;
const withKeys = (ranges) => ranges.map((r) => ({ key: (keySeq += 1), openTime: r.openTime, closeTime: r.closeTime }));

function editorFrom(day) {
  const open = day.isSet && !day.isClosed && day.ranges.length > 0;
  return { open, ranges: withKeys(day.ranges.length ? day.ranges : [{ openTime: '09:00', closeTime: '19:00' }]) };
}

function payloadFrom(editor) {
  return {
    isClosed: !editor.open,
    ranges: editor.open ? editor.ranges.map((r) => ({ openTime: r.openTime, closeTime: r.closeTime })) : [],
  };
}

function validate(editor) {
  if (!editor.open) return null;
  const sorted = [...editor.ranges].sort((a, b) => a.openTime.localeCompare(b.openTime));
  for (let i = 0; i < sorted.length; i += 1) {
    if (!sorted[i].openTime || !sorted[i].closeTime || toMinutes(sorted[i].closeTime) <= toMinutes(sorted[i].openTime)) {
      return 'Chaque plage doit finir après son heure de début.';
    }
    if (i > 0 && sorted[i].openTime < sorted[i - 1].closeTime) return 'Les plages ne doivent pas se chevaucher.';
  }
  return null;
}

function chipLabel(day) {
  if (!day.isSet) return 'Fermé';
  if (day.isClosed || day.ranges.length === 0) return 'Fermé';
  return `${Number(day.ranges[0].openTime.slice(0, 2))}h–${Number(day.ranges[day.ranges.length - 1].closeTime.slice(0, 2))}h`;
}

// Ouverture des journées une par une (il n'y a pas d'horaire récurrent :
// un jour reste fermé tant qu'il n'a pas été ouvert ici).
export default function DispoScreen({ onBack, reservations }) {
  const confirm = useConfirm();
  const showToast = useToast();
  const [days, setDays] = useState(null);
  const [error, setError] = useState(null);
  const [selectedDate, setSelectedDate] = useState(null);
  const [editor, setEditor] = useState(null);
  const [saving, setSaving] = useState(false);
  const [filter, setFilter] = useState('all');

  function load() {
    setError(null);
    return apiFetch('/admin/settings/daily-hours')
      .then((data) => {
        setDays(data.days);
        setSelectedDate((current) => current || data.days[0]?.date || null);
      })
      .catch((err) => setError(err.message));
  }

  useEffect(() => {
    load();
  }, []);

  const day = days?.find((d) => d.date === selectedDate) || null;

  useEffect(() => {
    if (day) setEditor(editorFrom(day));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedDate, days]);

  const dirty = useMemo(() => {
    if (!day || !editor) return false;
    return JSON.stringify(payloadFrom(editor)) !== JSON.stringify(payloadFrom(editorFrom(day)));
  }, [day, editor]);

  const dayRdv = (reservations ?? [])
    .filter((r) => r.reservation_date === selectedDate && ['pending', 'confirmed', 'completed'].includes(r.status))
    .sort((a, b) => a.start_time.localeCompare(b.start_time));

  function applyLocal(date, payload) {
    setDays((rows) => rows.map((d) => (d.date === date ? { ...d, isSet: true, ...payload } : d)));
  }

  async function save() {
    const problem = validate(editor);
    if (problem) {
      showToast(problem, 'error');
      return false;
    }
    setSaving(true);
    try {
      const payload = payloadFrom(editor);
      await apiFetch(`/admin/settings/daily-hours/${selectedDate}`, { method: 'PUT', body: payload });
      applyLocal(selectedDate, payload);
      showToast(`Horaires du ${formatDayLong(selectedDate).toLowerCase()} enregistrés.`, 'success');
      return true;
    } catch (err) {
      showToast(err.message, 'error');
      return false;
    } finally {
      setSaving(false);
    }
  }

  async function reset() {
    if (!(await confirm({ title: 'Réinitialiser ce jour ?', message: 'Il redevient « non défini », donc fermé.', confirmLabel: 'Réinitialiser', danger: false }))) return;
    try {
      await apiFetch(`/admin/settings/daily-hours/${selectedDate}`, { method: 'DELETE' });
      showToast('Jour réinitialisé (fermé).', 'success');
      load();
    } catch (err) {
      showToast(err.message, 'error');
    }
  }


  const updateRange = (key, patch) => setEditor((e) => ({ ...e, ranges: e.ranges.map((r) => (r.key === key ? { ...r, ...patch } : r)) }));
  const removeRange = (key) => setEditor((e) => ({ ...e, ranges: e.ranges.length > 1 ? e.ranges.filter((r) => r.key !== key) : e.ranges }));
  const addRange = () =>
    setEditor((e) => {
      if (e.ranges.length >= MAX_RANGES) return e;
      const last = e.ranges[e.ranges.length - 1];
      const start = last && last.closeTime < '20:00' ? last.closeTime : '14:00';
      const end = `${String(Math.min(23, Number(start.slice(0, 2)) + 2)).padStart(2, '0')}:${start.slice(3)}`;
      return { ...e, ranges: [...e.ranges, ...withKeys([{ openTime: start, closeTime: end }])] };
    });

  const today = todayStr();
  const shownDays = (days ?? []).filter((d) => {
    if (filter === 'open') return d.isSet && !d.isClosed && d.ranges.length > 0;
    if (filter === 'closed') return !(d.isSet && !d.isClosed && d.ranges.length > 0);
    return true;
  });

  return (
    <div className="m-screen m-has-savebar">
      <TopBar
        title="Disponibilités"
        back={{ label: 'Plus', onClick: onBack }}
      />

      {error && <ErrorText>{error}</ErrorText>}
      {!error && !days && <Loading />}

      {days && (
        <>
          <Chips
            label="Filtrer les jours"
            value={filter}
            onChange={setFilter}
            options={[
              { value: 'all', label: '60 prochains jours' },
              { value: 'open', label: 'Ouverts' },
              { value: 'closed', label: 'Fermés' },
            ]}
          />
          <div className="m-days" role="group" aria-label="Choisir un jour">
            {shownDays.map((d) => {
              const date = parseDate(d.date);
              const isOpen = d.isSet && !d.isClosed && d.ranges.length > 0;
              return (
                <button
                  key={d.date}
                  type="button"
                  aria-pressed={d.date === selectedDate}
                  className={`m-day-chip ${isOpen ? '' : 'is-closed'} ${d.date === selectedDate ? 'is-on' : ''}`}
                  onClick={() => setSelectedDate(d.date)}
                >
                  <span className="m-muted">{d.date === today ? 'Auj.' : DAY_SHORT[date.getDay()]}</span>
                  <strong>{date.getDate()}</strong>
                  <span className="m-day-chip-month">{MONTH_SHORT[date.getMonth()]}</span>
                  <span className="m-day-chip-hours">{chipLabel(d)}</span>
                </button>
              );
            })}
          </div>

          {day && editor && (
            <section className="m-card m-card-pad m-day-editor">
              <div className="m-switch-row">
                <span>
                  <strong className="m-block m-day-editor-title">{capitalize(formatDayLong(day.date))}</strong>
                  <span className="m-muted">
                    {editor.open ? 'Ouverte' : 'Fermée'}
                  </span>
                </span>
                <Switch checked={editor.open} label="Journée ouverte" onChange={(open) => setEditor((e) => ({ ...e, open }))} />
              </div>

              {editor.open && (
                <>
                  {editor.ranges.map((r, i) => (
                    <div key={r.key} className="m-range">
                      <div className="m-range-head">
                        <span className="m-eyebrow">Plage {i + 1}</span>
                        {editor.ranges.length > 1 && (
                          <button type="button" className="m-link m-link-sm m-link-danger" onClick={() => removeRange(r.key)}>Retirer</button>
                        )}
                      </div>
                      <div className="m-range-times">
                        <input type="time" aria-label={`Début de la plage ${i + 1}`} value={r.openTime} onChange={(e) => updateRange(r.key, { openTime: e.target.value })} />
                        <span aria-hidden="true">→</span>
                        <input type="time" aria-label={`Fin de la plage ${i + 1}`} value={r.closeTime} onChange={(e) => updateRange(r.key, { closeTime: e.target.value })} />
                      </div>
                    </div>
                  ))}
                  {editor.ranges.length < MAX_RANGES && (
                    <button type="button" className="m-btn m-btn-block" onClick={addRange}>+ Ajouter une plage</button>
                  )}
                </>
              )}
              {day.isSet && (
                <button type="button" className="m-link m-link-sm m-link-muted" onClick={reset}>Réinitialiser ce jour</button>
              )}
            </section>
          )}


          {day && (
            <section className="m-section">
              <h2 className="m-section-title m-section-title-sm">Rendez-vous ce jour-là</h2>
              {dayRdv.length === 0 ? (
                <p className="m-muted">Aucun rendez-vous.</p>
              ) : (
                <div className="m-card m-list">
                  {dayRdv.map((r) => (
                    <div key={r.id} className="m-list-item">
                      <strong className="m-time-inline">{r.start_time}</strong>
                      <span className="m-grow m-ellipsis">{r.client_name} · <span className="m-muted">{r.service_name}</span></span>
                      <Badge tone={STATUS_TONE[r.status]}>{STATUS_LABELS[r.status]}</Badge>
                    </div>
                  ))}
                </div>
              )}
              {dayRdv.length > 0 && !editor?.open && (
                <p className="m-warning">Fermer ce jour n'annule pas ses rendez-vous : prévenez les clients concernés.</p>
              )}
            </section>
          )}
        </>
      )}

      {dirty && (
        <div className="m-savebar">
          <button type="button" className="m-btn" onClick={() => setEditor(editorFrom(day))} disabled={saving}>Annuler</button>
          <button type="button" className="m-btn m-btn-primary" onClick={save} disabled={saving}>{saving ? 'Enregistrement…' : 'Enregistrer'}</button>
        </div>
      )}

    </div>
  );
}
