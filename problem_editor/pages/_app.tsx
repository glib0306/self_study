import type { AppProps } from 'next/app';
import { useEffect } from 'react';
import 'katex/dist/katex.min.css';
import { setUiLanguage, storedUiLanguage } from '../renderer/lib/i18n';
import '../styles/globals.css';

export default function ProblemEditorApp({ Component, pageProps }: AppProps) {
  // The sign-in screen appears in the language last chosen on this computer.
  useEffect(() => setUiLanguage(storedUiLanguage()), []);
  return <Component {...pageProps} />;
}
