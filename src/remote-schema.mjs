import { z } from 'zod';

// A small explicit public Typert contract, shared unchanged by both faces.
// Payload is JSON text; the controller validates the decoded management operation.
const stringCodec = name => {
  let schema;
  return {
    mode: 'strict',
    typeSymbol: `dsh-tool-router#${name}`,
    create: () => (schema ??= z.string().max(5 * 1024 * 1024)),
  };
};
const parameter = (namespace, name) => ({
  name,
  wire: name,
  source: 'json',
  codec: stringCodec(`${namespace}/invoke:${name}`)
});
function descriptor(namespace, payloadName) {
  return {
    id: `dsh-tool-router#${namespace}/invoke`,
    service: namespace,
    namespace,
    method: 'invoke',
    invocation: { kind: 'direct' },
    parameters: [parameter(namespace, 'method'), parameter(namespace, payloadName)],
    cancellation: { parameter: 'signal' },
    result: stringCodec(`${namespace}/invoke:result`),
  };
}
const toolRouterDescriptor = descriptor('toolRouter', 'payload');
const skillRouterDescriptor = descriptor('skillRouter', 'payloadJSON');
export const TYPERT_REMOTE = { package: 'dsh-tool-router', descriptors: [toolRouterDescriptor, skillRouterDescriptor] };
export const TYPERT = {
  package: 'dsh-tool-router',
  face: 'host',
  schemas: [],
  invocations: [toolRouterDescriptor, skillRouterDescriptor],
  model: { services: [], events: [], objects: [] },
};
