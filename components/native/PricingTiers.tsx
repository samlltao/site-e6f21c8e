'use client';

import {useState} from 'react';
import {InlineCopy} from './InlineCopy';

type Tier = {title:string;body:string};

const PAID_NAMES: {match:RegExp; label:string}[] = [
  {match:/练唱/, label:'练唱版'},
  {match:/长曲/, label:'长曲版'},
];

const IDLE_NOTICE = '云端收款服务尚未接通：两档云端方案暂时只能查看价格与额度，购买与结账入口会在接通后出现在这里。';

export function PricingTiers({items}: {items: Tier[]}) {
  const [annual,setAnnual]=useState(false);
  const [notice,setNotice]=useState('');
  const shown = [items[0], items[annual?2:1], items[annual?4:3]].filter(Boolean) as Tier[];
  return <>
    <div className="billing-switch" role="group" aria-label="查看账期">
      <button type="button" aria-pressed={!annual} onClick={()=>setAnnual(false)}>月付</button>
      <button type="button" aria-pressed={annual} onClick={()=>setAnnual(true)}>年付</button>
    </div>
    <div className="pricing-tiers" aria-live="polite">
      {shown.map((tier,i)=>{
        const paid = PAID_NAMES.find(p=>p.match.test(tier.title));
        return <article key={i}>
          <h3>{tier.title}</h3>
          {i>0 && <span className="pricing-badge">{i===1?'推荐 · ':''}即将开放</span>}
          <p><InlineCopy text={tier.body}/></p>
          {i===0
            ? <a className="quiet" href="/">免费分离一首歌</a>
            : <button type="button" className={i===1?'button tier-cta':'button secondary tier-cta'} onClick={()=>setNotice(`收款服务尚未接通，${paid?.label??'该方案'}暂时无法开通。接通后购买与取消都在账户中办理；现在可以先免费在本机分离。`)}>
                选择{paid?.label??'该方案'}
              </button>}
        </article>;
      })}
    </div>
    <p className="pricing-note" role="status" aria-live="polite" data-pay-status>{notice || IDLE_NOTICE}</p>
  </>;
}
