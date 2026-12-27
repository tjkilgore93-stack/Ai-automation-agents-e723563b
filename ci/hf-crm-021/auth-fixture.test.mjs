import test from 'node:test'
import assert from 'node:assert/strict'
import {A,token,verifyAuth} from './auth-fixture.mjs'
const key='isolated-test-secret-only-32-characters'
test('verified signed synthetic identity',()=>assert.equal(verifyAuth(key,'Bearer '+token(key,A)).sub,A))
test('wrong signature rejected',()=>assert.equal(verifyAuth(key,'Bearer '+token('wrong',A)),null))
test('expired signed identity rejected',()=>assert.equal(verifyAuth(key,'Bearer '+token(key,A,{exp:1})),null))
test('wrong audience or role rejected',()=>{assert.equal(verifyAuth(key,'Bearer '+token(key,A,{aud:'other'})),null);assert.equal(verifyAuth(key,'Bearer '+token(key,A,{role:'service_role'})),null)})
