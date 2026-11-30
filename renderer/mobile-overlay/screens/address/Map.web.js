import { View, Text, StyleSheet, Pressable, Platform } from 'react-native';
import React, { useState } from 'react';
import MapView, { Circle } from '@components/MapView';
import * as Location from 'expo-location';
import AsyncStorage from '@react-native-async-storage/async-storage';

import { useDispatch, useSelector } from "react-redux";
import { showAlert } from '@helpers/Common';

import Ionicons from '@expo/vector-icons/Ionicons';

import NewStyles from '@styles/NewStyles';
import MarkerIcon from '@assets/svg/MarkerIcon';
import { themeColor0, themeColor4 } from '@theme/Color';
import Button from '@components/Button';
import { fetchAddresses, setLatitude, setLongitude } from '@slices/addressSlice';
import { fetchRadii } from '@slices/radiusSlice';
import { uri } from '@services/URL';
import axios from 'axios';
import { showToastOrAlert, convertToEnglish } from '@helpers/Common';
import { useTranslation } from 'react-i18next';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

// محاسبه فاصله بین دو نقطه با استفاده از Haversine formula
const calculateDistance = (lat1, lon1, lat2, lon2) => {
    const R = 6371000; // شعاع زمین بر حسب متر
    const dLat = (lat2 - lat1) * Math.PI / 180;
    const dLon = (lon2 - lon1) * Math.PI / 180;
    const a =
        Math.sin(dLat / 2) * Math.sin(dLat / 2) +
        Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
        Math.sin(dLon / 2) * Math.sin(dLon / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return R * c; // فاصله بر حسب متر
};

const ADDRESS_FIELDS = [
    'title', 'fname', 'lname', 'telephone', 'mobile',
    'city', 'region', 'region_id', 'address', 'unit', 'number', 'floor',
    'latitude', 'longitude',
];
const NUMERIC_STRING_FIELDS = new Set(['region', 'unit', 'number', 'floor', 'mobile', 'telephone']);

const buildPayload = (address) =>
    ADDRESS_FIELDS.reduce((payload, key) => {
        if (address?.[key] !== undefined && address?.[key] !== null && address?.[key] !== '') {
            payload[key] = NUMERIC_STRING_FIELDS.has(key)
                ? convertToEnglish(String(address[key]))
                : address[key];
        }
        return payload;
    }, {});

export default function Map({ route, navigation }) {
    const isPicker = route?.params?.mode === 'picker';

    const { t } = useTranslation();
    const dispatch = useDispatch();
    const [loading, setLoading] = useState(false);
    const user = useSelector(state => state.user?.data);
    const address = useSelector(state => state?.address);
    const token = useSelector(state => state.auth?.token);
    const radiusData = useSelector(state => state.radius?.data);
    const [region, setRegion] = useState(null);

    // Fetch radii data when token is available
    React.useEffect(() => {
        if (token) {
            console.log('🔍 Fetching radii with token:', token.substring(0, 20) + '...');
            dispatch(fetchRadii(token));
        } else {
            console.log('⚠️ No token available for fetchRadii');
        }
    }, [token, dispatch]);

    // استخراج اولین radius از آرایه یا استفاده از داده یکتایی
    const radii = Array.isArray(radiusData) && radiusData.length > 0 ? radiusData[0] : radiusData;



    // بررسی اینکه آیا مکان انتخاب شده داخل دایره است
    const isLocationValid = () => {
        if (!address?.latitude || !address?.longitude) {
            return false;
        }

        if (radii && radii.latitude && radii.longitude && radii.radius) {
            const distance = calculateDistance(
                parseFloat(radii.latitude),
                parseFloat(radii.longitude),
                address?.latitude,
                address?.longitude
            );

            return distance <= parseFloat(radii.radius);
        }

        return true;
    };

    const getLocation = async () => {
        const { status } = await Location.requestForegroundPermissionsAsync();
        if (status !== 'granted') {
            showAlert(t('Error'), t('You have denied Loop access to your location!'));
        } else {
            try {
                const location = await Location.getCurrentPositionAsync();
                if (location) {
                    setRegion({
                        "latitude": location.coords.latitude,
                        "latitudeDelta": 0.001,
                        "longitude": location.coords.longitude,
                        "longitudeDelta": 0.001
                    })
                }
            } catch (e) {
                showAlert(t('Error'), t('To access your current location, you must turn on your location.'));
                console.log('Error while trying to get location: ', e);
            }
        }
    };

    const submitAddress = async () => {
        if (isPicker) {
            navigation.goBack();
            return;
        }
        setLoading(true);
        try {

            if (!token) {
                showToastOrAlert(t('Please log in first.'));
                setLoading(false);
                return;
            }

            // Validation: بررسی اینکه آیا مکان داخل دایره است
            if (radii && radii.latitude && radii.longitude && radii.radius) {
                const distance = calculateDistance(
                    parseFloat(radii.latitude),
                    parseFloat(radii.longitude),
                    address?.latitude,
                    address?.longitude
                );

                if (distance > parseFloat(radii.radius)) {
                    showToastOrAlert(t('Please select a location within the specified area!'));
                    setLoading(false);
                    return;
                }
            }

            const response = await axios.post(`${uri}/addresses`, buildPayload(address), {
                headers: {
                    'Accept': 'application/json',
                    'Authorization': `Bearer ${token}`
                }
            })
            if (response.status === 200 || response.status === 201) {
                showToastOrAlert(response?.data?.message || t('Address successfully registered'))
                dispatch(fetchAddresses(token));
                if (Platform.OS == 'web') {
                    window.history.back()
                } else {
                    navigation.goBack()
                }
            }

        } catch (error) {
            console.error('Submit address error:', error.response?.data);
            const message = error?.response ? (error?.response?.status ? error?.response?.data?.message : t('An unexpected error occurred!')) : t('Network error!');
            showToastOrAlert(message);
        } finally {
            setLoading(false);

        }
    }
    const insets = useSafeAreaInsets()
    return (
        <View style={NewStyles.container}>

            <MapView
                style={{ flex: 1 }}
                initialRegion={{
                    latitude: parseFloat(radii?.latitude) || 35.6892,
                    longitude: parseFloat(radii?.longitude) || 51.3890,
                    latitudeDelta: 0.01,
                    longitudeDelta: 0.01
                }}
                region={region}
                onRegionChangeComplete={(coordinates) => {
                    setRegion(null);

                    // بررسی اینکه آیا نقطه داخل دایره است یا نه
                    if (radii && radii.latitude && radii.longitude && radii.radius) {
                        const distance = calculateDistance(
                            parseFloat(radii.latitude),
                            parseFloat(radii.longitude),
                            coordinates?.latitude,
                            coordinates?.longitude
                        );

                        if (distance > parseFloat(radii.radius)) {
                            showToastOrAlert(t('Please select a location within the specified area!'));
                            return;
                        }
                    }

                    dispatch(setLatitude(coordinates?.latitude))
                    dispatch(setLongitude(coordinates?.longitude))
                }}
                mapType='standard'
                neshanApiKey={'web.1152adf3d8884734af16cc9e8f83e649'}
            >
                {radii && radii.latitude && radii.longitude && radii.radius ? (
                    <Circle
                        center={{
                            latitude: parseFloat(radii.latitude),
                            longitude: parseFloat(radii.longitude)
                        }}
                        radius={parseFloat(radii.radius)}
                        fillColor="rgba(52, 152, 219, 0.2)"
                        strokeColor="rgba(52, 152, 219, 0.8)"
                        strokeWidth={2}
                    />
                ) : (
                    // Test circle - برای تست کردن که Circle component کار می‌کند
                    <Circle
                        center={{
                            latitude: 35.6892, // تهران
                            longitude: 51.3890
                        }}
                        radius={1000} // 1 کیلومتر
                        fillColor="rgba(255, 0, 0, 0.2)"
                        strokeColor="rgba(255, 0, 0, 0.8)"
                        strokeWidth={2}
                    />
                )}
            </MapView>
            <View
                style={{
                    left: "50%",
                    marginLeft: -30,
                    marginTop: -60,
                    position: "absolute",
                    top: "50%",
                }}
            >
                <MarkerIcon />
            </View>
            <View style={{ position: 'absolute', backgroundColor: 'transparent', width: '100%', bottom: insets?.bottom+90, paddingHorizontal: '5%', alignItems: Platform.OS === 'web' ? 'center' : 'flex-end' }}>
                <Pressable style={[styles.locateBtn, NewStyles.center, NewStyles.shadow, NewStyles.border100]} onPress={() => { getLocation() }}>
                    <Ionicons name="locate" size={24} color={themeColor0.bgColor(1)} />
                </Pressable>
                <Button
                    title={t('Confirm')}
                    loading={loading}
                    disabled={!isLocationValid()}
                    onPress={() => {
                        if (!isLocationValid()) {
                            showToastOrAlert(t('Please find your desired location correctly on the map.'))
                            return;
                        } else {

                            submitAddress()
                        }
                    }}
                />
            </View>
        </View>
    )
}

const styles = StyleSheet.create({
    locateBtn: {
        height: 45,
        width: 45,
        backgroundColor: themeColor4.bgColor(1),
    },
})