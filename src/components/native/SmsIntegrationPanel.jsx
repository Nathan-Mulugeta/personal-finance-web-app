import { useEffect, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  CircularProgress,
  Typography,
} from '@mui/material';
import SmsOutlinedIcon from '@mui/icons-material/SmsOutlined';
import { getSmsPermissionStatus, isAndroidNativeApp, requestSmsPermissions } from '../../lib/native/financeSms';

export default function SmsIntegrationPanel() {
  const [permissions, setPermissions] = useState({ sms: false, notifications: false });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    if (isAndroidNativeApp()) {
      getSmsPermissionStatus()
        .then((status) => { if (active) setPermissions(status); })
        .catch(() => { if (active) setError('Could not check SMS permissions.'); });
    }
    return () => { active = false; };
  }, []);
  if (!isAndroidNativeApp()) return null;

  const enable = async () => {
    setLoading(true);
    setError('');
    try {
      const next = await requestSmsPermissions();
      setPermissions(next);
      if (!next.sms) setError('SMS access is needed to detect Telebirr and CBE transaction messages.');
      else if (!next.notifications) setError('Allow notifications so each transaction message can be categorized separately.');
    } catch {
      setError('Permission request did not complete. Try again in Android Settings.');
    } finally {
      setLoading(false);
    }
  };

  const enabled = permissions.sms && permissions.notifications;
  return (
    <Card sx={{ mb: 3, border: '1px solid', borderColor: 'divider' }}>
      <CardContent>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.25, mb: 1 }}>
          <SmsOutlinedIcon color="primary" />
          <Typography variant="h6">Bank SMS categorization</Typography>
        </Box>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
          Receive separate replyable notifications for Telebirr and CBE transaction messages. Suggested categories appear when you tap Categorize, and you can still type any category or transfer instruction. Exact category replies are saved directly; other replies use AI. Message text stays encrypted on this phone and is removed after a successful save. The latest CBE and Telebirr balances are kept encrypted on this phone for reconciliation.
        </Typography>
        {error && <Alert severity="info" sx={{ mb: 2 }}>{error}</Alert>}
        <Button
          variant={enabled ? 'outlined' : 'contained'}
          onClick={enable}
          disabled={loading}
          startIcon={loading ? <CircularProgress size={16} color="inherit" /> : null}
        >
          {loading ? 'Checking permissions…' : enabled ? 'Refresh permissions' : 'Enable SMS categorization'}
        </Button>
      </CardContent>
    </Card>
  );
}
