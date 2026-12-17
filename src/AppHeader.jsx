import React from 'react';
import { Mountain, Grid2X2, Crosshair, Moon, Sun } from 'lucide-react';

export default function AppHeader({ view, onChange, theme = 'light', onToggleTheme }) {
  const tiles = view === 'tiles';
  return <header className="header">
    <a className="brand" href="./" aria-label="Terra GeoTIFF Explorer">
      <span className="brand-icon"><Mountain size={19}/></span>
      terra<span className="brand-divider"/><span className="brand-sub">GeoTIFF Explorer</span>
    </a>
    <div className="header-actions">
    <div className="explorer-nav icon-mode-group" role="group" aria-label="Viewer mode">
      <button type="button" aria-pressed={tiles} className={`icon-tooltip nav-mode${tiles ? ' nav-active' : ''}`} data-tooltip="Virtual tiles" aria-label="Virtual tiles" onClick={() => !tiles && onChange('tiles')}><Grid2X2 size={17}/></button>
      <button type="button" aria-pressed={!tiles} className={`icon-tooltip nav-mode${!tiles ? ' nav-active' : ''}`} data-tooltip="Coordinate viewer" aria-label="Coordinate viewer" onClick={() => tiles && onChange('coordinates')}><Crosshair size={17}/></button>
    </div>
    <button type="button" className="theme-toggle icon-tooltip" aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'} data-tooltip={theme === 'dark' ? 'Light mode' : 'Dark mode'} aria-pressed={theme === 'dark'} onClick={onToggleTheme}>{theme === 'dark' ? <Sun size={17}/> : <Moon size={17}/>}</button>
    </div>
  </header>;
}
