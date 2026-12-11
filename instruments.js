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
// securityId 0 = disabled. MCX ids change every expiry month, so never hardcode guesses.
export const COMMODITIES = [
  { key: 'GOLD', name: 'Gold MCX', securityId: 0, exchangeSegment: 'MCX_COMM', instrument: 'FUTCOM' },
  { key: 'SILVER', name: 'Silver MCX', securityId: 0, exchangeSegment: 'MCX_COMM', instrument: 'FUTCOM' },
  { key: 'CRUDEOIL', name: 'Crude Oil MCX', securityId: 0, exchangeSegment: 'MCX_COMM', instrument: 'FUTCOM' },
  { key: 'NATURALGAS', name: 'Natural Gas MCX', securityId: 0, exchangeSegment: 'MCX_COMM', instrument: 'FUTCOM' },
  { key: 'COPPER', name: 'Copper MCX', securityId: 0, exchangeSegment: 'MCX_COMM', instrument: 'FUTCOM' },
  { key: 'ALUMINIUM', name: 'Aluminium MCX', securityId: 0, exchangeSegment: 'MCX_COMM', instrument: 'FUTCOM' }
];

export const DEFAULT_CONFIG = {
  mode: 'LOCAL', // 'LOCAL' | 'CLOUD'
  cloudUrl: '',
  deskKey: '', // set your own desk passcode in the extension settings
  clientId: '',
  accessToken: '',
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
