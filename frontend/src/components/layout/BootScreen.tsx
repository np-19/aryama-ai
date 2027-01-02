import { Brand } from '../ui/Brand';

export const BootScreen = () => (
  <div className="boot-screen" role="status" aria-label="Opening your workspace">
    <aside className="boot-screen-rail" aria-hidden="true">
      <div className="boot-screen-brand">
        <Brand asLink={false} />
      </div>
      <span className="ui-loading-shape" />
      <span className="ui-loading-shape" />
      <span className="ui-loading-shape" />
      <span className="ui-loading-shape" />
      <span className="ui-loading-shape boot-screen-rail-end" />
    </aside>
    <div className="boot-screen-content" aria-hidden="true">
      <div className="boot-screen-topbar">
        <span className="ui-loading-shape boot-screen-menu md:hidden" />
      </div>
      <div className="boot-screen-main">
        <div className="boot-screen-workbench">
          <div className="boot-screen-head">
            <span className="ui-loading-shape boot-screen-heading" />
            <span className="ui-loading-shape boot-screen-subtitle" />
          </div>
          <div className="boot-screen-panel">
            <div className="boot-screen-list">
              {[0, 1, 2, 3].map((item) => (
                <div key={item} className="boot-screen-row">
                  <span className="ui-loading-shape boot-screen-glyph" />
                  <span className="ui-loading-shape boot-screen-row-label" />
                  <span className="ui-loading-shape boot-screen-row-meta" />
                </div>
              ))}
            </div>
            <div className="boot-screen-preview">
              <span className="ui-loading-shape boot-screen-preview-title" />
              <span className="ui-loading-shape" />
              <span className="ui-loading-shape boot-screen-preview-line" />
              <span className="ui-loading-shape boot-screen-preview-cta" />
            </div>
          </div>
        </div>
      </div>
    </div>
    <span className="sr-only">Opening your workspace…</span>
  </div>
);
