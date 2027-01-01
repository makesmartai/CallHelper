import { FormEvent, useState } from 'react';
import { KEY_FIELDS, KeyId, KeyStatusMap, SavedKeys } from '../lib/apiKeys';

interface KeysDialogProps {
  status: KeyStatusMap | null;
  saving: boolean;
  error: string | null;
  onSave: (values: SavedKeys) => void;
  onContinueWithout: () => void;
}

export function KeysDialog({ status, saving, error, onSave, onContinueWithout }: KeysDialogProps) {
  const [values, setValues] = useState<SavedKeys>({});

  const [editing, setEditing] = useState<Partial<Record<KeyId, boolean>>>({});
  const hasChanges = Object.values(values).some((v) => v?.trim());

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const entered: SavedKeys = {};
    for (const field of KEY_FIELDS) {
      const value = values[field.id]?.trim();
      if (value) entered[field.id] = value;
    }
    onSave(entered);
  };

  const setValue = (id: KeyId, value: string) => {
    setValues((prev) => ({ ...prev, [id]: value }));
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/60 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-labelledby="keys-dialog-title"
    >
      <div className="flex min-h-full items-center justify-center p-4">
        <form
          onSubmit={handleSubmit}
          className="w-full max-w-lg bg-gray-900 border border-gray-700 rounded-lg shadow-xl p-5 space-y-4"
        >
          <div>
            <h2 id="keys-dialog-title" className="text-base font-semibold text-white">
              API keys
            </h2>
            <p className="text-xs text-gray-400 mt-1">
              Configured keys are hidden. New entries are saved in this browser and override server
              settings without changing your .env file.
            </p>
          </div>

          {KEY_FIELDS.map((field) => {
            const key = status?.[field.id];
            const configured = key?.configured;
            const showInput = !configured || editing[field.id];
            const hint = !key
              ? 'Status unavailable'
              : !configured
                ? 'Not configured'
                : key.source === 'env'
                  ? '✓ Configured · server/.env'
                  : '✓ Configured · browser';
            return (
              <div key={field.id} className="space-y-2 border-t border-gray-800 pt-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-sm font-medium text-gray-100">{field.label}</span>
                  <div className="flex items-center gap-3">
                    <span
                      className={configured ? 'text-xs text-emerald-300' : 'text-xs text-gray-400'}
                    >
                      {hint}
                    </span>
                    {configured && (
                      <button
                        type="button"
                        disabled={saving}
                        className="text-xs text-sky-300 hover:underline"
                        aria-label={(showInput ? 'Cancel change to ' : 'Change ') + field.label}
                        onClick={() => {
                          setEditing((prev) => ({ ...prev, [field.id]: !showInput }));
                          setValue(field.id, '');
                        }}
                      >
                        {showInput ? 'Cancel' : 'Change'}
                      </button>
                    )}
                  </div>
                </div>
                {showInput && (
                  <>
                    <input
                      id={`key-${field.id}`}
                      aria-label={field.label + ' API key'}
                      type="password"
                      autoComplete="off"
                      spellCheck={false}
                      value={values[field.id] ?? ''}
                      onChange={(event) => setValue(field.id, event.target.value)}
                      placeholder={configured ? 'Enter replacement key' : field.placeholder}
                      className="w-full bg-gray-800 border border-gray-700 rounded px-3 py-1.5 text-sm text-gray-100 font-mono focus:outline-none focus:border-emerald-600"
                    />
                    <p className="text-xs text-gray-500">
                      {field.help}{' '}
                      <a
                        href={field.href}
                        target="_blank"
                        rel="noreferrer"
                        className="text-emerald-500 hover:text-emerald-400 underline"
                      >
                        Get a key
                      </a>
                    </p>
                  </>
                )}
              </div>
            );
          })}

          {error && (
            <div className="px-3 py-1.5 bg-red-950 border border-red-800 rounded text-xs text-red-300">
              {error}
            </div>
          )}

          <div className="flex items-center justify-between gap-3 pt-2">
            <button
              type="button"
              onClick={onContinueWithout}
              className="px-3 py-1.5 rounded text-sm font-medium bg-gray-800 hover:bg-gray-700 text-gray-300 transition-colors"
            >
              Close
            </button>
            <button
              type="submit"
              disabled={saving || !hasChanges}
              className="px-3 py-1.5 rounded text-sm font-semibold bg-emerald-700 hover:bg-emerald-600 text-white disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
            >
              {saving ? 'Saving…' : 'Save keys'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
