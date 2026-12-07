import jwt from 'jsonwebtoken';

export const authenticate = (req, res, next) => {
  const authHeader = req.headers.authorization;
  if (!authHeader?.startsWith('Bearer ')) {
    return res.status(401).json({ message: 'Unauthorized: token missing' });
  }

  const token = authHeader.split(' ')[1];
  try {
    const decoded = jwt.verify(token, process.env.SESSION_SECRET);
    req.user = decoded;
    next();
  } catch {
    return res.status(401).json({ message: 'Unauthorized: token invalid or expired' });
  }
};

const MOBILE_WORKER_COMPANY_ID = 3;

export const requireMobileWorker = (req, res, next) => {
  if (req.user?.company_id !== MOBILE_WORKER_COMPANY_ID) {
    return res.status(403).json({ message: 'Akses hanya untuk mobile worker company_id = 3' });
  }
  next();
};

export const requireAdmin = (req, res, next) => {
  if (!req.user?.isManagement) {
    return res.status(403).json({ message: 'Forbidden: hanya management yang diizinkan' });
  }
  next();
};
