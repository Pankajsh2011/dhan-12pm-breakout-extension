export const INDICES = [
  { key: 'NIFTY', name: 'NIFTY 50', securityId: 13, exchangeSegment: 'IDX_I', instrument: 'INDEX' },
  { key: 'BANKNIFTY', name: 'BANK NIFTY', securityId: 25, exchangeSegment: 'IDX_I', instrument: 'INDEX' },
  { key: 'FINNIFTY', name: 'FIN NIFTY', securityId: 27, exchangeSegment: 'IDX_I', instrument: 'INDEX' },
  { key: 'MIDCPNIFTY', name: 'MIDCAP NIFTY', securityId: 442, exchangeSegment: 'IDX_I', instrument: 'INDEX' },
  { key: 'SENSEX', name: 'SENSEX', securityId: 51, exchangeSegment: 'IDX_I', instrument: 'INDEX' }
];

// High-momentum NSE F&O / Index heavyweights (NSE_EQ)
export const DEFAULT_MOMENTUM_STOCKS = [
  { symbol: 'RELIANCE', name: 'Reliance Industries', securityId: 2885, exchangeSegment: 'NSE_EQ', indexGroup: 'NIFTY' },
  { symbol: 'HDFCBANK', name: 'HDFC Bank', securityId: 1333, exchangeSegment: 'NSE_EQ', indexGroup: 'BANKNIFTY' },
  { symbol: 'ICICIBANK', name: 'ICICI Bank', securityId: 4963, exchangeSegment: 'NSE_EQ', indexGroup: 'BANKNIFTY' },
  { symbol: 'SBIN', name: 'State Bank of India', securityId: 3045, exchangeSegment: 'NSE_EQ', indexGroup: 'BANKNIFTY' },
  { symbol: 'AXISBANK', name: 'Axis Bank', securityId: 5900, exchangeSegment: 'NSE_EQ', indexGroup: 'BANKNIFTY' },
  { symbol: 'KOTAKBANK', name: 'Kotak Mahindra Bank', securityId: 1922, exchangeSegment: 'NSE_EQ', indexGroup: 'BANKNIFTY' },
  { symbol: 'INFY', name: 'Infosys', securityId: 1594, exchangeSegment: 'NSE_EQ', indexGroup: 'NIFTY' },
  { symbol: 'TCS', name: 'Tata Consultancy', securityId: 11536, exchangeSegment: 'NSE_EQ', indexGroup: 'NIFTY' },
  { symbol: 'BHARTIARTL', name: 'Bharti Airtel', securityId: 10604, exchangeSegment: 'NSE_EQ', indexGroup: 'NIFTY' },
  { symbol: 'LT', name: 'Larsen & Toubro', securityId: 11483, exchangeSegment: 'NSE_EQ', indexGroup: 'NIFTY' },
  { symbol: 'BAJFINANCE', name: 'Bajaj Finance', securityId: 317, exchangeSegment: 'NSE_EQ', indexGroup: 'FINNIFTY' },
  { symbol: 'MARUTI', name: 'Maruti Suzuki', securityId: 10999, exchangeSegment: 'NSE_EQ', indexGroup: 'NIFTY' },
  { symbol: 'TATAMOTORS', name: 'Tata Motors', securityId: 3456, exchangeSegment: 'NSE_EQ', indexGroup: 'NIFTY' },
  { symbol: 'ADANIENT', name: 'Adani Enterprises', securityId: 25, exchangeSegment: 'NSE_EQ', indexGroup: 'NIFTY' },
  { symbol: 'TRENT', name: 'Trent Ltd', securityId: 1964, exchangeSegment: 'NSE_EQ', indexGroup: 'MIDCPNIFTY' },
  { symbol: 'HAL', name: 'Hindustan Aeronautics', securityId: 2303, exchangeSegment: 'NSE_EQ', indexGroup: 'MIDCPNIFTY' },
  { symbol: 'BEL', name: 'Bharat Electronics', securityId: 383, exchangeSegment: 'NSE_EQ', indexGroup: 'MIDCPNIFTY' },
  { symbol: 'SUNPHARMA', name: 'Sun Pharma', securityId: 3351, exchangeSegment: 'NSE_EQ', indexGroup: 'NIFTY' }
];

// Commodity (MCX) future contracts watched with the same 12 PM high/low engine.
// Fill the REAL near-expiry contract securityId from Dhan scrip master:
//   https://images.dhan.co/api-data/api-scrip-master.csv  (filter segment MCX_COMM / FUTCOM)
// securityId 0 = disabled. Ids below were filled from the scrip master on 2026-12-11
// for the nearest liquid contracts; REFILL them every expiry roll (ids expire with the contract).
export const COMMODITIES = [
  { key: 'GOLD', name: 'Gold MCX (GOLDM 05Jan2027)', securityId: 578779, expiry: '2027-01-05', exchangeSegment: 'MCX_COMM', instrument: 'FUTCOM' },
  { key: 'SILVER', name: 'Silver MCX (SILVER100 31Dec2026)', securityId: 578641, expiry: '2026-12-31', exchangeSegment: 'MCX_COMM', instrument: 'FUTCOM' },
  { key: 'CRUDEOIL', name: 'Crude Oil MCX (18Dec2026)', securityId: 576264, expiry: '2026-12-18', exchangeSegment: 'MCX_COMM', instrument: 'FUTCOM' },
  { key: 'NATURALGAS', name: 'Natural Gas MCX (28Dec2026)', securityId: 578249, expiry: '2026-12-28', exchangeSegment: 'MCX_COMM', instrument: 'FUTCOM' },
  { key: 'COPPER', name: 'Copper MCX (31Dec2026)', securityId: 581714, expiry: '2026-12-31', exchangeSegment: 'MCX_COMM', instrument: 'FUTCOM' },
  { key: 'ALUMINIUM', name: 'Aluminium MCX (31Dec2026)', securityId: 581712, expiry: '2026-12-31', exchangeSegment: 'MCX_COMM', instrument: 'FUTCOM' }
];

export const DEFAULT_CONFIG = {
  mode: 'LOCAL', // 'LOCAL' | 'CLOUD'
  broker: 'DHAN', // 'DHAN' | 'MSTOCK' | 'SHOONYA'
  cloudUrl: '',
  deskKey: '', // set your own desk passcode in the extension settings
  clientId: '',
  accessToken: '',
  mstockApiType: 'TYPEB', // 'TYPEB' | 'TYPEA'
  mstockApiKey: '',
  mstockAccessToken: '',
  shoonyaUserId: '',
  shoonyaSessionToken: '',
  tokenSavedAt: 0,
  selectedIndexKey: 'NIFTY',
  patternInterval: '5', // '5' | '15' | '25'
  pollIntervalSec: 5,
  breakoutBufferPct: 0.05,
  touchZonePct: 0.08,
  reversalPct: 0.06,
  cooldownMinutes: 5,
  soundEnabled: true,
  notificationsEnabled: true,
  customStocks: [],
  fnoEnabled: true,
  fnoPremiumJumpPct: 8,
  commodityEnabled: true,
  customCommodities: []
};
