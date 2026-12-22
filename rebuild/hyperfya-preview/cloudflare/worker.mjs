import preview from '../worker/index.js';
import {authenticatedHandler} from './access.mjs';
export default authenticatedHandler(preview);
