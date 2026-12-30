/**
 * 프로시저럴 구름(2026-11-25 오너 "상태마다 섞기") — 두 규칙을 한 밀도로 섞는다.
 *  · 흐름(flow): 서로를 휘게 하는 노이즈 — 큰 구름의 결.  · 뭉게(puff): 세포 노이즈 덩이 — 동글동글한 윤곽.
 * 구름량이 많을수록 뭉게에서 흐름으로 옮겨 간다(`cloudLook`). 시간축이 노이즈의 셋째 차원이라 구름이 교체되지 않고 **이어서 변한다**.
 * 하늘색은 그리지 않는다 — 투명 바탕에 구름만(색 = briefing.css 의 --cl-lit/--cl-body/--cl-shade). 여기는 셰이더와 값뿐이고, 언제·얼마나
 * 자주 그리나는 ProceduralClouds 가 정한다.
 */

export interface CloudLook {
  /** 0 흐름 .. 1 뭉게. */
  mix: number;
  /** 밀도 임계 — 클수록 적게 덮는다. */
  threshold: number;
  /** 가장자리 부드러움(임계 위로 이 폭에서 0→1). */
  soft: number;
  /** 짙어지는 빠르기. */
  opacity: number;
}

/** 구름량 1~4 → 모양. 시안에서 눈으로 맞춘 값(1 대체로 맑음 · 2 구름 조금 · 3 구름 많음/비 · 4 흐림). */
const LOOK: Record<1 | 2 | 3 | 4, CloudLook> = {
  1: { mix: 0.75, threshold: 0.585, soft: 0.15, opacity: 3.4 },
  2: { mix: 0.7, threshold: 0.551, soft: 0.155, opacity: 3.5 },
  3: { mix: 0.55, threshold: 0.472, soft: 0.182, opacity: 2.8 },
  4: { mix: 0.2, threshold: 0.352, soft: 0.328, opacity: 3.2 },
};

/** 카드 높이(px) → 덮는 구름 좌표 길이. 구름 덩이의 크기를 **픽셀로** 비슷하게 유지한다 — 세로로 긴 카드에서 구름 하나가 카드를 통째로 덮거나 비지 않게. */
export function cloudSpan(heightPx: number): number {
  return Math.min(2, Math.max(0.85, heightPx / 165));
}

export function cloudLook(cloud: number): CloudLook {
  return LOOK[Math.min(4, Math.max(1, Math.round(cloud))) as 1 | 2 | 3 | 4];
}

export const VERTEX_SHADER = "attribute vec2 a;void main(){gl_Position=vec4(a,0.,1.);}";

/** R 화면 크기(px) · Z 카드 높이가 덮는 구름 좌표 길이(픽셀 기준 크기를 맞춘다) · T 시간 · P = (섞임, 임계, 부드러움, 짙기) · 색 셋 · W 옆으로 흐른 거리. 출력은 미리 곱한 알파. */
export const FRAGMENT_SHADER = `precision highp float;
uniform vec2 R;uniform float T,W,Z;uniform vec4 P;uniform vec3 uLit,uBody,uShade;
float h(vec3 p){p=fract(p*vec3(.1031,.1030,.0973));p+=dot(p,p.yxz+33.33);return fract((p.x+p.y)*p.z);}
vec3 h3(vec3 p){p=fract(p*vec3(.1031,.1030,.0973));p+=dot(p,p.yxz+33.33);return fract((p.xxy+p.yxx)*p.zyx);}
float n(vec3 x){vec3 i=floor(x),f=fract(x);f=f*f*f*(f*(f*6.-15.)+10.);
return mix(mix(mix(h(i),h(i+vec3(1,0,0)),f.x),mix(h(i+vec3(0,1,0)),h(i+vec3(1,1,0)),f.x),f.y),mix(mix(h(i+vec3(0,0,1)),h(i+vec3(1,0,1)),f.x),mix(h(i+vec3(0,1,1)),h(i+vec3(1,1,1)),f.x),f.y),f.z);}
float fb(vec3 p){float a=.5,s=0.;for(int i=0;i<5;i++){s+=a*n(p);p=p*2.03+vec3(7.1,3.7,1.3);a*=.5;}return s/.97;}
float cell(vec3 p){vec3 i=floor(p),f=fract(p);float d=1.;for(int x=-1;x<=1;x++)for(int y=-1;y<=1;y++)for(int z=-1;z<=1;z++){vec3 o=vec3(float(x),float(y),float(z));vec3 q=o+h3(i+o)-f;d=min(d,dot(q,q));}return 1.-sqrt(d);}
float den(vec2 u){
 float K=P.x;
 vec3 p=vec3(u*vec2(1.55,2.65),T*.05);
 vec2 q=vec2(fb(p*1.1+vec3(1.7,9.2,0.)),fb(p*1.1+vec3(8.3,2.8,0.)))-.5;
 float flow=fb(p+vec3(q*vec2(1.5,1.0),0.));
 vec3 r=vec3(u*vec2(2.3,3.1)+q*mix(.8,.4,K),T*.055+4.);
 float puff=cell(r)*.60+cell(r*2.1)*.27+cell(r*4.3)*.13;
 float big=fb(vec3(u*vec2(1.25,1.9)+q*.4,T*.045+21.));
 float v=mix(flow,.62*big+.55*puff-.06,K);
 return smoothstep(0.,P.z,v-P.y);}
void main(){
 vec2 v=gl_FragCoord.xy/R;
 vec2 u=vec2((v.x-.5)*R.x/R.y,v.y)*Z+vec2(W,0.);
 float d=den(u);
 if(d<.002){gl_FragColor=vec4(0.);return;}
 vec2 L=normalize(vec2(-.35,1.));float s=0.;
 for(int i=1;i<=4;i++){float fi=float(i);s+=den(u+L*.034*fi*(.7+.3*fi));}
 float l=exp(-s*.62),pw=1.-exp(-d*3.);
 float sh=smoothstep(.02,.92,clamp(l*mix(.72,1.,pw)+.10*pw,0.,1.));
 vec3 k=sh<.5?mix(uShade,uBody,sh*2.):mix(uBody,uLit,sh*2.-1.);
 k=mix(k,uLit,smoothstep(.55,.08,d)*l*.4);
 float a=1.-exp(-d*P.w);
 gl_FragColor=vec4(k*a,a);}`;
