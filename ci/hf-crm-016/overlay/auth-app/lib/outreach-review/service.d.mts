type Scope = { organizationId: string; leadId: string }
type Draft = {id:string;revision:number;recipient:string;subject:string;body:string;fingerprint:string;reviewRecorded:boolean;current:boolean}
type Options = {enabled:boolean;verifyUser:()=>Promise<{userId:string}>;workspaceRole:(user:string)=>Promise<string|null>;organizations:(user:string)=>Promise<Array<{id:string;name:string;role:string}|null>>;rpc:(name:string,params:Record<string,unknown>)=>Promise<unknown>}
export function createFounderReview(o:Options): {
 context():Promise<Array<{id:string;name:string}>>
 read(i:Scope):Promise<{status:'held'|'ready';draft:Draft|null;canSend:false}>
 save(i:Scope&{revision:number;subject:string;body:string}):Promise<Draft&{canSend:false}>
 approve(i:Scope&{draftId:string;fingerprint:string;confirmed:boolean}):Promise<{id:string;revision:number;reviewRecorded:true;canSend:false}>
}
