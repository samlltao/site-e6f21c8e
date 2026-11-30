import { InlineCopy } from './InlineCopy';
import { SiteHeader, SiteFooter } from '@/components/site/SiteChrome';
import { uiStringsFor } from '@/lib/ui-strings';
import VocalTool from './VocalTool';
import type { NativeRouteProps } from './registry';

export function HomePage({route, content, config}: NativeRouteProps) {
  return <>
    <SiteHeader config={config} path={route.path}/>
    <main id="main-content">
      <section className="home-field" aria-labelledby="home-title">
        <div className="container home-workbench">
          <div className="home-intro">
            <h1 id="home-title">{content.h1}</h1>
            <p className="lead"><InlineCopy text={content.heroText}/></p>
          </div>
          <VocalTool s={uiStringsFor(config.language)} />
        </div>
      </section>
      <div className="container home-reading">
        {content.sections.map(section => <section className="reading-section" id={section.id} key={section.id}>
          <h2>{section.title}</h2><p><InlineCopy text={section.body}/></p>
          {section.steps?.length ? <ol>{section.steps.map(step => <li key={step.title}><h3>{step.title}</h3><p><InlineCopy text={step.body}/></p></li>)}</ol> : null}
          {section.items?.map(item => <div key={item.title}><h3>{item.title}</h3><p><InlineCopy text={item.body}/></p></div>)}
        </section>)}
        {content.faq?.map(item => <details className="reading-section" key={item.question}><summary>{item.question}</summary><p><InlineCopy text={item.answer}/></p></details>)}
        {content.ctas?.filter(cta => !cta.primary).map(cta => <a className="quiet" key={cta.href} href={cta.href}>{cta.label}</a>)}
      </div>
    </main>
    <SiteFooter config={config}/>
  </>;
}
