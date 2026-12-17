import React, { useEffect, useState } from 'react';
import TileExplorer from './TileExplorer';
import LegacyViewer from './LegacyViewer';
import AppHeader from './AppHeader';

class ViewerBoundary extends React.Component {
  state = { error: null };
  static getDerivedStateFromError(error) { return { error }; }
  componentDidUpdate(previous) {
    if (previous.source !== this.props.source && this.state.error) this.setState({ error: null });
  }
  render() {
    if (this.state.error) return <div className="error-message" role="alert">
      <span>Could not open {this.props.label}: {this.state.error.message}</span>
      <button type="button" onClick={() => this.setState({ error: null })}>Retry view</button>
    </div>;
    return this.props.children;
  }
}

export default function App() {
  const [theme, setTheme] = useState(() => {
    try { return window.localStorage?.getItem('terra-theme') === 'dark' ? 'dark' : 'light'; }
    catch { return 'light'; }
  });
  useEffect(() => {
    if (typeof document !== 'undefined') document.documentElement.dataset.theme = theme;
    try { window.localStorage?.setItem('terra-theme', theme); } catch { /* Storage can be disabled. */ }
  }, [theme]);
  const [view, setView] = useState('tiles');
  const [source, setSource] = useState('');
  const [coordinatesOpened, setCoordinatesOpened] = useState(false);
  function changeView(next) {
    if (next === 'coordinates') setCoordinatesOpened(true);
    setView(next);
  }
  return <div className="app-shell" data-theme={theme}>
    <AppHeader view={view} onChange={changeView} theme={theme} onToggleTheme={() => setTheme(value => value === 'dark' ? 'light' : 'dark')}/>
    <section className="viewer-page" hidden={view !== 'tiles'} aria-label="Virtual tiles view">
      <ViewerBoundary label="virtual tiles" source={source}>
        <TileExplorer active={view === 'tiles'} sourceName={source} onSourceChange={setSource}/>
      </ViewerBoundary>
    </section>
    {coordinatesOpened && <section className="viewer-page" hidden={view !== 'coordinates'} aria-label="Coordinate view">
      <ViewerBoundary label="coordinate viewer" source={source}>
        <LegacyViewer active={view === 'coordinates'} sourceName={source} onSourceChange={setSource}/>
      </ViewerBoundary>
    </section>}
  </div>;
}
