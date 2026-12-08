export function subscribeViewport(onChange: () => void) {
  window.addEventListener('resize', onChange);
  return () => window.removeEventListener('resize', onChange);
}

export function viewportDevice(): 'mobile' | 'tablet' | 'desktop' {
  return window.innerWidth < 600 ? 'mobile' : window.innerWidth < 1700 ? 'tablet' : 'desktop';
}

export function compactWorkspace(): boolean {
  return window.innerWidth <= 1100;
}

export function subscribeTheme(onChange: () => void) {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
  return () => observer.disconnect();
}

export function documentTheme(): 'light' | 'dark' {
  return document.documentElement.classList.contains('dark') ? 'dark' : 'light';
}