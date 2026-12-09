import type { AppProps } from 'next/app';
import 'katex/dist/katex.min.css';
import '../styles/globals.css';

export default function LearningExplorerApp({ Component, pageProps }: AppProps) {
  return <Component {...pageProps} />;
}
