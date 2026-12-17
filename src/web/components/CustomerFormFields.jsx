import { useEffect, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import api from '@shared/utils/api.js';

export const WASCHEN_EMPLOYEE_OTHER_VALUE = '__other__';

export const emptyCustomerForm = {
  name: '',
  phone: '',
  birth_date: '',
  spouse_occupation: '',
  children_count: '',
  has_baby: '0',
  children_occupation: '',
  province_id: '',
  regency_id: '',
  district_id: '',
  village_id: '',
  house_number: '',
  street_detail: '',
  address_note: '',
  referral_source_id: '',
  referral_waschen_branch: '',
  referral_employee_id: '',
  referral_employee_name: '',
  tier: '',
  status: 'Aktif',
};

export const inputClass =
  'w-full rounded-[12px] border border-slate-200 bg-slate-50 px-3 py-2.5 text-[13px] text-slate-800 transition duration-150 focus:bg-white focus:border-blue-400 focus:outline-none focus:shadow-[0_0_0_3px_rgba(59,130,246,.12)]';

export function customerToForm(row = {}) {
  const isWaschenReferral = String(row.referral_source_code || '').toLowerCase() === 'waschen';
  const hasManualEmployee =
    isWaschenReferral && !row.referral_employee_id && Boolean(String(row.referral_employee_name || '').trim());

  return {
    name: row.name || '',
    phone: row.phone || '',
    birth_date: row.birth_date ? String(row.birth_date).slice(0, 10) : '',
    spouse_occupation: row.spouse_occupation || '',
    children_count: row.children_count == null ? '' : String(row.children_count),
    has_baby: row.has_baby ? '1' : '0',
    children_occupation: row.children_occupation || '',
    province_id: row.province_id ? String(row.province_id) : '',
    regency_id: row.regency_id ? String(row.regency_id) : '',
    district_id: row.district_id ? String(row.district_id) : '',
    village_id: row.village_id ? String(row.village_id) : '',
    house_number: row.house_number || '',
    street_detail: row.street_detail || '',
    address_note: row.address_note || '',
    referral_source_id: row.referral_source_id ? String(row.referral_source_id) : '',
    referral_waschen_branch: row.referral_waschen_branch ? String(row.referral_waschen_branch) : '',
    referral_employee_id: hasManualEmployee
      ? WASCHEN_EMPLOYEE_OTHER_VALUE
      : row.referral_employee_id
        ? String(row.referral_employee_id)
        : '',
    referral_employee_name: hasManualEmployee ? String(row.referral_employee_name || '') : '',
    tier: row.tier || '',
    status: row.status || 'Aktif',
  };
}

export function formToPayload(form) {
  const isOtherEmployee = form.referral_employee_id === WASCHEN_EMPLOYEE_OTHER_VALUE;

  return {
    name: form.name.trim(),
    phone: form.phone.trim() || null,
    birth_date: form.birth_date || null,
    spouse_occupation: form.spouse_occupation.trim() || null,
    children_count: form.children_count === '' ? null : Number(form.children_count),
    has_baby: form.has_baby === '1',
    children_occupation: form.children_occupation.trim() || null,
    province_id: form.province_id ? Number(form.province_id) : null,
    regency_id: form.regency_id ? Number(form.regency_id) : null,
    district_id: form.district_id ? Number(form.district_id) : null,
    village_id: form.village_id ? Number(form.village_id) : null,
    house_number: form.house_number.trim() || null,
    street_detail: form.street_detail.trim() || null,
    address_note: form.address_note.trim() || null,
    referral_source_id: form.referral_source_id ? Number(form.referral_source_id) : null,
    referral_waschen_branch: form.referral_waschen_branch ? String(form.referral_waschen_branch) : null,
    referral_employee_id: isOtherEmployee
      ? null
      : form.referral_employee_id
        ? Number(form.referral_employee_id)
        : null,
    referral_employee_name: isOtherEmployee ? form.referral_employee_name.trim() : null,
    tier: form.tier.trim() || null,
    status: form.status || 'Aktif',
  };
}

function hasFamilyInfo(form) {
  return (
    Boolean(String(form.spouse_occupation || '').trim()) ||
    String(form.children_count ?? '') !== '' ||
    Boolean(String(form.children_occupation || '').trim()) ||
    form.has_baby === '1'
  );
}

export default function CustomerFormFields({
  form,
  setForm,
  showStatus = true,
  showTier = true,
}) {
  const [familyOpen, setFamilyOpen] = useState(() => hasFamilyInfo(form));
  const [provinces, setProvinces] = useState([]);
  const [regencies, setRegencies] = useState([]);
  const [districts, setDistricts] = useState([]);
  const [villages, setVillages] = useState([]);
  const [referralSources, setReferralSources] = useState([]);
  const [waschenBranches, setWaschenBranches] = useState([]);
  const [waschenEmployees, setWaschenEmployees] = useState([]);
  const [loadingWilayah, setLoadingWilayah] = useState(false);
  const [loadingWaschenEmployees, setLoadingWaschenEmployees] = useState(false);

  const selectedReferral = referralSources.find(
    (row) => Number(row.id) === Number(form.referral_source_id)
  );
  const isWaschenReferral = String(selectedReferral?.code || '').toLowerCase() === 'waschen';

  useEffect(() => {
    const loadMaster = async () => {
      try {
        const [provinceRes, referralRes] = await Promise.all([
          api.get('/wilayah/provinces'),
          api.get('/wilayah/referral-sources'),
        ]);
        setProvinces(provinceRes.data.provinces || []);
        setReferralSources(referralRes.data.referral_sources || []);
      } catch (err) {
        console.error('[CustomerFormFields/master]', err.message);
      }
    };
    loadMaster();
  }, []);

  useEffect(() => {
    if (!isWaschenReferral) {
      setWaschenBranches([]);
      return;
    }
    const loadBranches = async () => {
      try {
        const { data } = await api.get('/pos-customers/waschen-referral-branches');
        setWaschenBranches(data.branches || []);
      } catch (err) {
        console.error('[CustomerFormFields/waschenBranches]', err.message);
      }
    };
    loadBranches();
  }, [isWaschenReferral]);

  useEffect(() => {
    if (!isWaschenReferral || !form.referral_waschen_branch) {
      setWaschenEmployees([]);
      return;
    }
    const loadEmployees = async () => {
      setLoadingWaschenEmployees(true);
      try {
        const { data } = await api.get('/pos-customers/waschen-employees', {
          params: { branch: form.referral_waschen_branch },
        });
        setWaschenEmployees(data.employees || []);
      } catch (err) {
        console.error('[CustomerFormFields/waschenEmployees]', err.message);
        setWaschenEmployees([]);
      } finally {
        setLoadingWaschenEmployees(false);
      }
    };
    loadEmployees();
  }, [isWaschenReferral, form.referral_waschen_branch]);

  useEffect(() => {
    const loadRegencies = async () => {
      if (!form.province_id) {
        setRegencies([]);
        return;
      }
      setLoadingWilayah(true);
      try {
        const { data } = await api.get('/wilayah/regencies', {
          params: { province_id: form.province_id },
        });
        setRegencies(data.regencies || []);
      } finally {
        setLoadingWilayah(false);
      }
    };
    loadRegencies();
  }, [form.province_id]);

  useEffect(() => {
    const loadDistricts = async () => {
      if (!form.regency_id) {
        setDistricts([]);
        return;
      }
      setLoadingWilayah(true);
      try {
        const { data } = await api.get('/wilayah/districts', {
          params: { regency_id: form.regency_id },
        });
        setDistricts(data.districts || []);
      } finally {
        setLoadingWilayah(false);
      }
    };
    loadDistricts();
  }, [form.regency_id]);

  useEffect(() => {
    const loadVillages = async () => {
      if (!form.district_id) {
        setVillages([]);
        return;
      }
      setLoadingWilayah(true);
      try {
        const { data } = await api.get('/wilayah/villages', {
          params: { district_id: form.district_id },
        });
        setVillages(data.villages || []);
      } finally {
        setLoadingWilayah(false);
      }
    };
    loadVillages();
  }, [form.district_id]);

  const updateField = (key, value) => {
    setForm((prev) => {
      const next = { ...prev, [key]: value };
      if (key === 'province_id') {
        next.regency_id = '';
        next.district_id = '';
        next.village_id = '';
      }
      if (key === 'regency_id') {
        next.district_id = '';
        next.village_id = '';
      }
      if (key === 'district_id') {
        next.village_id = '';
      }
      if (key === 'referral_source_id') {
        const source = referralSources.find((row) => Number(row.id) === Number(value));
        const waschen = String(source?.code || '').toLowerCase() === 'waschen';
        if (!waschen) {
          next.referral_waschen_branch = '';
          next.referral_employee_id = '';
          next.referral_employee_name = '';
        }
      }
      if (key === 'referral_waschen_branch') {
        next.referral_employee_id = '';
        next.referral_employee_name = '';
      }
      if (key === 'referral_employee_id') {
        if (value !== WASCHEN_EMPLOYEE_OTHER_VALUE) {
          next.referral_employee_name = '';
        }
      }
      return next;
    });
  };

  return (
    <div className="space-y-3">
      <div className="grid gap-3 md:grid-cols-2">
        <label className="block space-y-1.5 text-[12.5px] text-slate-600 md:col-span-2">
          <span className="font-medium">Nama</span>
          <input
            required
            value={form.name}
            onChange={(e) => updateField('name', e.target.value)}
            className={inputClass}
            placeholder="Contoh: Anada"
          />
        </label>
        <label className="block space-y-1.5 text-[12.5px] text-slate-600">
          <span className="font-medium">Telepon / WhatsApp</span>
          <input
            value={form.phone}
            onChange={(e) => updateField('phone', e.target.value)}
            className={inputClass}
            placeholder="Contoh: 08111111111 atau +61412345678"
          />
        </label>
        <label className="block space-y-1.5 text-[12.5px] text-slate-600">
          <span className="font-medium">Tanggal Lahir</span>
          <input
            type="date"
            value={form.birth_date}
            onChange={(e) => updateField('birth_date', e.target.value)}
            className={inputClass}
          />
        </label>
      </div>

      <div className="rounded-[12px] border border-slate-200">
        <button
          type="button"
          onClick={() => setFamilyOpen((v) => !v)}
          aria-expanded={familyOpen}
          className="flex w-full items-center justify-between px-3 py-2.5 text-[12.5px]"
        >
          <span>
            <span className="font-medium text-slate-700">Info Keluarga</span>{' '}
            <span className="text-slate-400">(opsional)</span>
          </span>
          <ChevronDown
            className={`w-4 h-4 text-slate-500 transition-transform duration-150 ${
              familyOpen ? 'rotate-180' : ''
            }`}
          />
        </button>
        {familyOpen && (
          <div className="grid gap-3 border-t border-slate-200 p-3 md:grid-cols-2">
            <label className="block space-y-1.5 text-[12.5px] text-slate-600">
              <span className="font-medium">Pekerjaan Suami/Istri</span>
              <input
                value={form.spouse_occupation}
                onChange={(e) => updateField('spouse_occupation', e.target.value)}
                maxLength={150}
                className={inputClass}
                placeholder="Contoh: Karyawan swasta"
              />
            </label>
            <label className="block space-y-1.5 text-[12.5px] text-slate-600">
              <span className="font-medium">Jumlah Anak</span>
              <input
                type="number"
                min={0}
                max={99}
                step={1}
                value={form.children_count}
                onChange={(e) => updateField('children_count', e.target.value)}
                className={inputClass}
                placeholder="Contoh: 2"
              />
            </label>
            <label className="block space-y-1.5 text-[12.5px] text-slate-600">
              <span className="font-medium">Punya Bayi</span>
              <select
                value={form.has_baby}
                onChange={(e) => updateField('has_baby', e.target.value)}
                className={inputClass}
              >
                <option value="0">Tidak</option>
                <option value="1">Ya</option>
              </select>
            </label>
            <label className="block space-y-1.5 text-[12.5px] text-slate-600">
              <span className="font-medium">Pekerjaan Anak</span>
              <input
                value={form.children_occupation}
                onChange={(e) => updateField('children_occupation', e.target.value)}
                maxLength={150}
                className={inputClass}
                placeholder="Contoh: Pelajar"
              />
            </label>
          </div>
        )}
      </div>

      <div className="grid gap-3 md:grid-cols-2">
        <label className="block space-y-1.5 text-[12.5px] text-slate-600">
          <span className="font-medium">Provinsi</span>
          <select
            value={form.province_id}
            onChange={(e) => updateField('province_id', e.target.value)}
            className={inputClass}
          >
            <option value="">Pilih provinsi</option>
            {provinces.map((row) => (
              <option key={row.id} value={row.id}>
                {row.name}
              </option>
            ))}
          </select>
        </label>
        <label className="block space-y-1.5 text-[12.5px] text-slate-600">
          <span className="font-medium">Kabupaten / Kota</span>
          <select
            value={form.regency_id}
            onChange={(e) => updateField('regency_id', e.target.value)}
            disabled={!form.province_id}
            className={inputClass}
          >
            <option value="">Pilih kabupaten/kota</option>
            {regencies.map((row) => (
              <option key={row.id} value={row.id}>
                {row.name}
              </option>
            ))}
          </select>
        </label>
        <label className="block space-y-1.5 text-[12.5px] text-slate-600">
          <span className="font-medium">Kecamatan</span>
          <select
            value={form.district_id}
            onChange={(e) => updateField('district_id', e.target.value)}
            disabled={!form.regency_id}
            className={inputClass}
          >
            <option value="">Pilih kecamatan</option>
            {districts.map((row) => (
              <option key={row.id} value={row.id}>
                {row.name}
              </option>
            ))}
          </select>
        </label>
        <label className="block space-y-1.5 text-[12.5px] text-slate-600">
          <span className="font-medium">Kelurahan</span>
          <select
            value={form.village_id}
            onChange={(e) => updateField('village_id', e.target.value)}
            disabled={!form.district_id}
            className={inputClass}
          >
            <option value="">Pilih kelurahan</option>
            {villages.map((row) => (
              <option key={row.id} value={row.id}>
                {row.name}
              </option>
            ))}
          </select>
        </label>
      </div>

      {loadingWilayah && (
        <p className="text-[11.5px] text-slate-400">Memuat data wilayah...</p>
      )}

      <div className="grid gap-3 md:grid-cols-2">
        <label className="block space-y-1.5 text-[12.5px] text-slate-600">
          <span className="font-medium">Nomor Rumah</span>
          <input
            value={form.house_number}
            onChange={(e) => updateField('house_number', e.target.value)}
            className={inputClass}
            placeholder="Contoh: 14"
          />
        </label>
        <label className="block space-y-1.5 text-[12.5px] text-slate-600">
          <span className="font-medium">Tahu Cleanox Dari</span>
          <select
            value={form.referral_source_id}
            onChange={(e) => updateField('referral_source_id', e.target.value)}
            className={inputClass}
          >
            <option value="">Pilih sumber</option>
            {referralSources.map((row) => (
              <option key={row.id} value={row.id}>
                {row.name}
              </option>
            ))}
          </select>
        </label>
        {isWaschenReferral && (
          <>
            <label className="block space-y-1.5 text-[12.5px] text-slate-600">
              <span className="font-medium">Cabang Waschen</span>
              <select
                required
                value={form.referral_waschen_branch}
                onChange={(e) => updateField('referral_waschen_branch', e.target.value)}
                className={inputClass}
              >
                <option value="">Pilih cabang</option>
                {waschenBranches.map((row) => (
                  <option key={row.code} value={row.code}>
                    {row.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="block space-y-1.5 text-[12.5px] text-slate-600">
              <span className="font-medium">Pegawai Waschen</span>
              <select
                required
                value={form.referral_employee_id}
                onChange={(e) => updateField('referral_employee_id', e.target.value)}
                disabled={!form.referral_waschen_branch}
                className={inputClass}
              >
                <option value="">
                  {form.referral_waschen_branch ? 'Pilih pegawai' : 'Pilih cabang terlebih dahulu'}
                </option>
                {waschenEmployees.map((row) => (
                  <option key={row.employee_id} value={row.employee_id}>
                    {row.full_name}
                  </option>
                ))}
                <option value={WASCHEN_EMPLOYEE_OTHER_VALUE}>Lainnya</option>
              </select>
            </label>
            {loadingWaschenEmployees && (
              <p className="text-[11.5px] text-slate-400 md:col-span-2">Memuat pegawai cabang...</p>
            )}
            {form.referral_employee_id === WASCHEN_EMPLOYEE_OTHER_VALUE && (
              <label className="block space-y-1.5 text-[12.5px] text-slate-600">
                <span className="font-medium">Nama Pegawai</span>
                <input
                  required
                  value={form.referral_employee_name}
                  onChange={(e) => updateField('referral_employee_name', e.target.value)}
                  className={inputClass}
                  placeholder="Contoh: Joseph"
                  pattern="[^\d]*"
                  title="Nama pegawai hanya boleh huruf (tanpa angka)"
                />
              </label>
            )}
          </>
        )}
        <label className="block space-y-1.5 text-[12.5px] text-slate-600 md:col-span-2">
          <span className="font-medium">Detail Lengkap (Nama Jalan)</span>
          <textarea
            rows={2}
            value={form.street_detail}
            onChange={(e) => updateField('street_detail', e.target.value)}
            className={inputClass}
            placeholder="Contoh: Jl. Melati Raya Blok A"
          />
        </label>
        <label className="block space-y-1.5 text-[12.5px] text-slate-600 md:col-span-2">
          <span className="font-medium">Catatan Patokan Alamat</span>
          <textarea
            rows={2}
            value={form.address_note}
            onChange={(e) => updateField('address_note', e.target.value)}
            className={inputClass}
            placeholder="Contoh: Sebelah warung makan, pagar hitam"
          />
        </label>
      </div>

      {(showTier || showStatus) && (
        <div className="grid gap-3 sm:grid-cols-2">
          {showTier && (
            <label className="block space-y-1.5 text-[12.5px] text-slate-600">
              <span className="font-medium">Tier (opsional)</span>
              <input
                value={form.tier}
                onChange={(e) => updateField('tier', e.target.value)}
                placeholder="Contoh: Regular"
                className={inputClass}
              />
            </label>
          )}
          {showStatus && (
            <label className="block space-y-1.5 text-[12.5px] text-slate-600">
              <span className="font-medium">Status</span>
              <select
                value={form.status}
                onChange={(e) => updateField('status', e.target.value)}
                className={inputClass}
              >
                <option value="Aktif">Aktif</option>
                <option value="Nonaktif">Nonaktif</option>
              </select>
            </label>
          )}
        </div>
      )}
    </div>
  );
}
