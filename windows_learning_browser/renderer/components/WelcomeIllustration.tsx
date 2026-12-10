/** Decorative illustration of the About page header. */
import React from 'react';

export function WelcomeIllustration() {
  return (
    <svg className="welcome-art" viewBox="0 0 360 150" aria-hidden="true">
      <defs>
        <linearGradient id="hill1" x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stopColor="#86efac" />
          <stop offset="1" stopColor="#22c55e" />
        </linearGradient>
        <linearGradient id="hill2" x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stopColor="#4ade80" />
          <stop offset="1" stopColor="#15803d" />
        </linearGradient>
        <linearGradient id="screen" x1="0" x2="1" y1="0" y2="1">
          <stop offset="0" stopColor="#bfdbfe" />
          <stop offset="1" stopColor="#60a5fa" />
        </linearGradient>
      </defs>
      <circle cx="300" cy="34" r="18" fill="#fde68a" />
      <path d="M0 120 Q 70 70 150 105 T 360 95 L360 150 L0 150 Z" fill="url(#hill1)" opacity="0.9" />
      <path d="M0 140 Q 110 95 220 128 T 360 122 L360 150 L0 150 Z" fill="url(#hill2)" />
      <g transform="translate(36 30)">
        <path d="M30 4 L56 16 L30 28 L4 16 Z" fill="#1e293b" />
        <rect x="18" y="20" width="24" height="12" rx="3" fill="#334155" />
        <line x1="56" y1="16" x2="56" y2="34" stroke="#f59e0b" strokeWidth="2.5" />
        <circle cx="56" cy="36" r="3" fill="#f59e0b" />
      </g>
      <g transform="translate(150 40)">
        <rect x="0" y="0" width="120" height="76" rx="7" fill="#1e293b" />
        <rect x="6" y="6" width="108" height="64" rx="3" fill="url(#screen)" />
        <rect x="16" y="16" width="52" height="6" rx="3" fill="#fff" opacity="0.9" />
        <rect x="16" y="28" width="80" height="5" rx="2.5" fill="#fff" opacity="0.6" />
        <rect x="16" y="38" width="70" height="5" rx="2.5" fill="#fff" opacity="0.6" />
        <rect x="16" y="50" width="34" height="10" rx="5" fill="#2563eb" />
        <path d="M-12 78 L132 78 L124 88 L-4 88 Z" fill="#cbd5e1" />
      </g>
      <g fill="#fff" opacity="0.9">
        <circle cx="120" cy="28" r="2" />
        <circle cx="132" cy="16" r="1.5" />
        <circle cx="290" cy="80" r="1.8" />
      </g>
    </svg>
  );
}
