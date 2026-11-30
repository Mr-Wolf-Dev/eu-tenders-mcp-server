export type BillingEventName = 'tender-extracted' | 'award-notice' | 'mcp-query';

export interface BillingMeter {
  charge(eventName: BillingEventName, count?: number): Promise<void>;
}
