export type RegisterRow = {id:string;business:string;sector:string;channel:'email'|'unverified';disposition:'HOLD'|'SUPPRESS';reason:string;canSend:false;canApprove:false}
type RegisterSourceRow = {organizationId:string;id:string;business:string;sector?:string;email?:string|null;priorHardBounce?:boolean;reply?:boolean;optOut?:boolean;subscriptionStatus?:string}
export function createRegisterReader(options:{founderReview:{context():Promise<Array<{id:string}>>};readScopedRegister:(organizationId:string)=>Promise<RegisterSourceRow[]>}):{list(organizationId:string):Promise<RegisterRow[]>}
