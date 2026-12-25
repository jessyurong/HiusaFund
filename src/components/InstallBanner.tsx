import { useEffect, useState } from 'react';
import {
  getInstallPrompt,
  isIosSafari,
  isStandalone,
  promptInstall,
  subscribeInstallPrompt,
} from '../lib/pwa';

const DISMISS_KEY = 'hiusa-install-banner-dismissed';

export default function InstallBanner() {
  const [promptAvailable, setPromptAvailable] = useState(() => getInstallPrompt() !== null);
  const [installing, setInstalling] = useState(false);
  const [dismissed, setDismissed] = useState(() => {
    try {
      return localStorage.getItem(DISMISS_KEY) === '1';
    } catch {
      return false;
    }
  });

  useEffect(() => {
    const sync = () => setPromptAvailable(getInstallPrompt() !== null);
    sync();
    return subscribeInstallPrompt(sync);
  }, []);

  if (dismissed || isStandalone()) return null;

  const ios = isIosSafari();
  if (!promptAvailable && !ios) return null;

  const dismiss = () => {
    try {
      localStorage.setItem(DISMISS_KEY, '1');
    } catch {
      // Ignore storage errors (private mode etc.).
    }
    setDismissed(true);
  };

  const install = async () => {
    if (installing) return;
    setInstalling(true);
    try {
      await promptInstall();
      setPromptAvailable(false);
    } finally {
      setInstalling(false);
    }
  };

  return (
    <div className="install-banner" role="region" aria-label="Install Hiusa Fund app">
      <div className="install-banner-copy">
        <strong>Install Hiusa Fund</strong>
        <span>
          {ios
            ? 'Tap Share, then “Add to Home Screen” to install the app.'
            : 'Add it to your home screen for quick, full-screen access.'}
        </span>
      </div>
      <div className="install-banner-actions">
        {promptAvailable ? (
          <button
            type="button"
            className="btn btn-primary btn-sm"
            aria-disabled={installing}
            onClick={() => void install()}
          >
            {installing ? 'Installing…' : 'Install app'}
          </button>
        ) : null}
        <button type="button" className="btn btn-ghost btn-sm" onClick={dismiss}>
          Not now
        </button>
      </div>
    </div>
  );
}
