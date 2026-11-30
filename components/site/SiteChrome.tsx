'use client';
import type {SiteConfig} from '@/lib/site-config';
import { usePathname } from 'next/navigation';
import {uiStringsFor} from '@/lib/ui-strings';

type ChromeProps = {config:SiteConfig; path?:string; currentPath?:string};
export function SiteHeader({config,path='/',currentPath}:ChromeProps) {
  const pathname=usePathname();
  const activePath=pathname ?? currentPath ?? path;
  const s=uiStringsFor(config.language);
  const links=config.nav.map(({href,label})=><a key={href} href={href} aria-current={href===activePath?'page':undefined}>{label}</a>);
  return <><a className="skip-link" href="#main-content">{s.skip}</a><header className="site-header"><div className="shell chrome-row"><a className="brand" href="/">{config.brandLogo&&<img src={config.brandLogo} alt="" width="32" height="32"/>}{config.brandName}</a><nav className="desktop-nav" aria-label={s.nav}>{links}</nav><details className="mobile-nav"><summary>{s.menu}</summary><nav aria-label={s.nav}>{links}</nav></details></div></header></>;
}
export function SiteFooter({config}:ChromeProps) {
  const s=uiStringsFor(config.language);
  return <footer className="site-footer"><div className="shell"><div className="footer-grid"><a className="brand" href="/">{config.brandName}</a><nav aria-label={s.footer}>{config.footerGroups?.map(group=><div key={group.title}><strong>{group.title}</strong>{group.links.map(link=><a key={link.href} href={link.href}>{link.label}</a>)}</div>)}</nav></div><p className="small">© {new Date().getFullYear()} {config.brandName}。{config.footerNote} <a href="https://shipsite.ai">由 ShipSite 构建</a></p></div></footer>;
}
